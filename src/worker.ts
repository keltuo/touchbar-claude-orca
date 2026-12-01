// Touchbar Claude for Orca: keeps the Touch Bar app (and Orca's status bar) in step with every
// agent Orca runs, and carries out what you tap on the Touch Bar (jump to an agent, type a slash
// command into its terminal, answer a permission prompt). The worker stays up while the plugin is
// on, because it owns a status bar item.
import type { OrcaWorkerApi } from 'orca/worker'
import { Bridge, projectCommands, type InboxAction } from './bridge.ts'
import { parsePrompt } from './prompt.ts'
import { summarize, type SessionRow, type TokenSummary } from './usage.ts'
import { AgentBook, agentName, needsYou, statusBar, type Action, type AgentState, type WorkspaceInfo } from './state.ts'

/** Full rescan (agents that closed, workspaces renamed); events cover everything in between. */
const RESCAN_MS = 10_000
/** state.json is rewritten at least this often, so the app can tell the plugin is alive. */
const HEARTBEAT_MS = 4_000
/** Today's tokens are re-read this often, and soon after an agent finishes. */
const TOKENS_MS = 60_000
/** Claude Code picks a numbered choice on the digit alone; Return would land in the next screen. */
const ANSWER_WITH_ENTER = false

/** The plugin's settings (contributes.settings), as Orca's Settings page edits them. */
interface Settings {
  showStatusBar: boolean
  showTokens: boolean
  sendCommands: boolean
  answerPrompts: boolean
}
const DEFAULTS: Settings = { showStatusBar: true, showTokens: true, sendCommands: true, answerPrompts: true }

type AgentListRow = {
  terminalId: string | null
  title: string | null
  agent: string | null
  state: AgentState
  stateStartedAt: number
  sessionId?: string | null
}

let stop: (() => void) | null = null

export default function activate(orca: OrcaWorkerApi): void {
  const book = new AgentBook()
  const bridge = new Bridge()
  const log = (m: string) => orca.log(m)
  const call = orca.host.call.bind(orca.host) as (method: string, params?: unknown) => Promise<any>

  // MARK: Settings

  let settings: Settings = { ...DEFAULTS }
  const loadSettings = async () => {
    try {
      const all = (await orca.settings.get()) as Record<string, unknown>
      const pick = (k: keyof Settings) => (typeof all[k] === 'boolean' ? (all[k] as boolean) : DEFAULTS[k])
      settings = {
        showStatusBar: pick('showStatusBar'),
        showTokens: pick('showTokens'),
        sendCommands: pick('sendCommands'),
        answerPrompts: pick('answerPrompts')
      }
    } catch (e) {
      log(`settings: ${String(e)}`)
    }
    changed()
    void refreshTokens()
  }
  const accepts = (): Action[] => [
    'focus',
    ...(settings.sendCommands ? (['send'] as const) : []),
    ...(settings.answerPrompts ? (['answer'] as const) : [])
  ]

  // MARK: Writing state out

  let writeTimer: ReturnType<typeof setTimeout> | null = null
  let lastBar = ''
  const flush = () => {
    writeTimer = null
    try {
      bridge.writeState(book.snapshot(process.pid, accepts()))
    } catch (e) {
      log(`cannot write ${bridge.dir}: ${String(e)}`)
    }
    const bar = { ...statusBar(book, Date.now(), settings.showTokens ? tokens : null), visible: settings.showStatusBar }
    const key = JSON.stringify(bar)
    if (key !== lastBar) {
      lastBar = key
      call('statusBar.update', { id: 'mascot', ...bar }).catch((e) => log(`statusBar.update: ${String(e)}`))
    }
  }
  /** Coalesces bursts (a tool call fires two hooks and a status change) into one write. */
  const changed = () => {
    if (!writeTimer) writeTimer = setTimeout(flush, 120)
  }

  // MARK: Today's tokens (Agent Session History)

  let tokens: TokenSummary | null = null
  let tokensWarned = false
  let tokensTimer: ReturnType<typeof setTimeout> | null = null
  const refreshTokens = async () => {
    if (!settings.showTokens) {
      if (tokens) { tokens = null; changed() }
      return
    }
    try {
      const r = await call('agent.listSessions', { limit: 200 })
      const rows: SessionRow[] = (r?.sessions ?? []).map((x: { agent?: string; updatedAt?: number; totalTokens?: number }) => ({
        agent: x.agent ?? '',
        updatedAt: x.updatedAt ?? 0,
        totalTokens: x.totalTokens ?? 0
      }))
      const next = summarize(rows, Date.now(), r?.truncated === true)
      if (JSON.stringify(next) !== JSON.stringify(tokens)) { tokens = next; changed() }
    } catch (e) {
      if (!tokensWarned) log(`agent.listSessions: ${String(e)} (today's tokens stay hidden)`)
      tokensWarned = true
    }
  }
  /** After an agent finishes, its tokens are in the history a moment later. */
  const tokensSoon = () => {
    if (tokensTimer) clearTimeout(tokensTimer)
    tokensTimer = setTimeout(() => void refreshTokens(), 5_000)
  }

  // MARK: Permission prompts

  /** The prompt on the agent's screen, or null; undefined when the terminal can't be read. */
  const screenPrompt = async (terminalId: string) => {
    try {
      const r = await call('terminal.read', { terminalId, maxLines: 40 })
      return parsePrompt(r?.lines ?? [])
    } catch (e) {
      log(`terminal.read ${terminalId}: ${String(e)}`)
      return undefined
    }
  }

  /** Reads the prompt of an agent that waits on you; the prompt may draw just after the status changes. */
  const readPrompt = async (key: string, attempt = 0) => {
    const row = book.get(key)
    if (!row?.terminalId || !needsYou(row.state)) return
    const prompt = await screenPrompt(row.terminalId)
    if (prompt === undefined) return
    if (book.setPrompt(key, prompt)) changed()
    if (!prompt && attempt < 3) setTimeout(() => void readPrompt(key, attempt + 1), 500)
  }

  // MARK: Scanning Orca

  const commandCache = new Map<string, string[]>()
  let scanning = false
  const rescan = async () => {
    if (scanning) return
    scanning = true
    try {
      const seen = new Set<string>()
      let workspaces: { id: string; name: string; project?: string | null; path: string; branch: string | null; status?: { terminalCount: number } }[] = []
      try {
        workspaces = (await call('workspace.list', { includeStatus: true })).workspaces ?? []
      } catch (e) {
        log(`workspace.list: ${String(e)}`)
      }
      book.setWorkspaces(
        workspaces.map<WorkspaceInfo>((w) => ({
          id: w.id,
          name: w.name,
          project: w.project ?? '',
          branch: w.branch ?? '',
          path: w.path
        }))
      )
      // Every workspace with a terminal open, then the focused one (agents.list with no id always
      // works, even if Orca names it differently from workspace.list).
      const ids: (string | undefined)[] = workspaces
        .filter((w) => (w.status?.terminalCount ?? 0) > 0)
        .map((w) => w.id)
        .slice(0, 40)
      ids.push(undefined)
      for (const workspaceId of ids) {
        let agents: AgentListRow[] = []
        try {
          agents = (await call('agents.list', workspaceId ? { workspaceId } : {})).agents ?? []
        } catch {
          continue // closed meanwhile, or a host we can't reach
        }
        const focused = book.workspace(book.focusedWorkspaceId) ? book.focusedWorkspaceId : undefined
        for (const a of agents) {
          if (!workspaceId && a.terminalId && seen.has(a.terminalId)) continue
          const row = book.update({ ...a, workspaceId: workspaceId ?? focused })
          if (row) seen.add(row.key)
        }
      }
      book.reconcile(seen)
      for (const r of book.agents) if (needsYou(r.state) && !r.prompt) void readPrompt(r.key, 3)
      for (const w of workspaces) {
        if (!book.agents.some((r) => r.workspaceId === w.id)) continue
        if (!commandCache.has(w.path)) commandCache.set(w.path, projectCommands(w.path))
        book.setProjectCommands(w.id, commandCache.get(w.path) ?? [])
      }
      if (commandCache.size > 200) commandCache.clear() // re-read now and then: commands get added
      changed()
    } finally {
      scanning = false
    }
  }

  // MARK: Events and hooks

  orca.events.on('agent.status.changed', (p) => {
    const row = book.update({
      terminalId: p.terminalId,
      paneKey: p.paneKey,
      workspaceId: p.workspaceListId ?? p.workspaceId,
      title: p.title,
      state: p.mainAgent?.state ?? p.state,
      stateStartedAt: p.mainAgent?.stateStartedAt,
      sessionId: p.sessionId
    })
    if (row && !row.projectCommands.length && row.path) {
      if (!commandCache.has(row.path)) commandCache.set(row.path, projectCommands(row.path))
      row.projectCommands = commandCache.get(row.path) ?? []
    }
    if (row && needsYou(row.state) && !row.prompt) void readPrompt(row.key)
    if (row?.state === 'done') tokensSoon()
    // A new terminal, or one in a workspace we haven't listed yet: fill in the rest soon.
    if (row && (!row.agent || !row.workspaceName)) setTimeout(() => void rescan(), 500)
    changed()
  })

  orca.events.on('workspace.changed', ({ context }) => {
    book.focusedWorkspaceId = context?.workspaceId ?? null
    book.focusedTerminals = context?.terminals.map((t) => t.id) ?? []
    changed()
    void rescan()
  })

  orca.events.on('workspace.removed', (p) => {
    book.removeWorkspace(p.workspaceListId ?? p.workspaceId)
    changed()
  })

  // Observe only: return at once, so Claude Code is never kept waiting on us.
  orca.hooks.on('agent.tool.before', (e) => {
    book.tool(e.terminalId, e.tool, e.agent)
    changed()
  })
  orca.hooks.on('agent.tool.after', (e) => {
    book.tool(e.terminalId, null, e.agent)
    changed()
  })

  // MARK: What the Touch Bar asks for

  const focus = async (terminalId: string) => {
    const r = await call('terminal.focus', { terminalId })
    if (!r?.focused) log(`terminal.focus ${terminalId}: Orca did not move to it`)
  }

  const jump = async (): Promise<string> => {
    const target = book.jumpTarget()
    if (!target?.terminalId) return 'No agents are running in Orca.'
    await focus(target.terminalId)
    return `${agentName(target)} · ${target.workspaceName || target.title}`
  }

  const handle = async (a: InboxAction) => {
    switch (a.action) {
      case 'focus':
        await focus(a.terminalId)
        break
      case 'send':
        if (!settings.sendCommands) return log('slash command ignored: turned off in Settings')
        await call('terminal.sendText', { terminalId: a.terminalId, text: a.text, enter: a.enter === true })
        break
      case 'answer':
        await answer(a.terminalId, a.key)
        break
      case 'jump':
        await jump()
        break
    }
  }

  /** Types a choice into a permission prompt, but only while that very prompt is on screen. */
  const answer = async (terminalId: string, key: string) => {
    if (!settings.answerPrompts) return log('answer ignored: turned off in Settings')
    const row = book.get(terminalId)
    if (!row || !needsYou(row.state) || !row.prompt?.options.some((o) => o.key === key)) {
      return log(`answer ${key} ignored: ${terminalId} has no prompt offering it`)
    }
    // Look again right before typing: a digit typed anywhere else would go into the chat box.
    const now = await screenPrompt(terminalId)
    if (!now?.options.some((o) => o.key === key)) {
      if (now !== undefined && book.setPrompt(row.key, now)) changed()
      return log(`answer ${key} ignored: the prompt is no longer on screen`)
    }
    await call('terminal.sendText', { terminalId, text: key, enter: ANSWER_WITH_ENTER })
    book.setPrompt(row.key, null)
    changed()
  }

  orca.commands.register('touchbar-claude.jump', () => jump())
  orca.commands.register('touchbar-claude.status', () => {
    const rows = book.agents
    if (!rows.length) return 'No agents are running in Orca.'
    return rows
      .map((r) => `${agentName(r)} · ${r.workspaceName || r.title || r.key} · ${r.state}${r.tool ? ` (${r.tool})` : ''}`)
      .join('\n')
  })

  // MARK: Start

  orca.settings.onDidChange(() => void loadSettings())
  void loadSettings()
  bridge.listen(handle, log)
  const heartbeat = setInterval(flush, HEARTBEAT_MS) // also turns "Done" back into "Ready"
  const scanner = setInterval(() => void rescan(), RESCAN_MS)
  const tokenTicker = setInterval(() => void refreshTokens(), TOKENS_MS)
  void rescan()
  log(`Touchbar Claude bridge at ${bridge.dir}`)

  stop = () => {
    clearInterval(heartbeat)
    clearInterval(scanner)
    clearInterval(tokenTicker)
    if (tokensTimer) clearTimeout(tokensTimer)
    if (writeTimer) clearTimeout(writeTimer)
    bridge.close()
    bridge.clearState()
  }
}

export function deactivate(): void {
  stop?.()
  stop = null
}
