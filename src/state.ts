// What the agents in Orca are doing, kept the way the Touchbar Claude app reads it.
// Pure logic, no Orca or Node calls: src/worker.ts feeds it events and writes it out.
import type { Prompt } from './prompt.ts'
import { tokensText, tokensTooltip, type TokenSummary } from './usage.ts'

export type AgentState = 'working' | 'blocked' | 'waiting' | 'done'
export type Mood = 'idle' | 'working' | 'waiting' | 'done'

/** One agent, as written to state.json (times in ms since 1970). */
export interface AgentRow {
  /** terminalId when Orca names it, else its paneKey. */
  key: string
  terminalId: string | null
  workspaceId: string | null
  workspaceName: string
  project: string
  branch: string
  path: string
  title: string
  agent: string
  state: AgentState
  /** When it entered `state`. */
  since: number
  /** When it started working on the current prompt (kept while it waits on you, and when done). */
  workStart: number
  /** Last change of any kind (state, tool). */
  updated: number
  sessionId: string | null
  /** The tool it is running now (from the agent.tool hooks), '' while it thinks. */
  tool: string
  /** The project's own slash commands and skills (names only), for the Touch Bar's "/" page. */
  projectCommands: string[]
  /** The permission prompt on screen while it waits on you, read from its terminal; else null. */
  prompt: Prompt | null
}

export interface WorkspaceInfo {
  id: string
  name: string
  project: string
  branch: string
  path: string
}

/** How long "Done" stays up before the bar goes back to Ready (same as the app). */
export const DONE_HOLD_MS = 60_000

export class AgentBook {
  private rows = new Map<string, AgentRow>()
  private workspaces = new Map<string, WorkspaceInfo>()
  focusedWorkspaceId: string | null = null
  focusedTerminals: string[] = []

  constructor(private now: () => number = Date.now) {}

  get agents(): AgentRow[] {
    return [...this.rows.values()].sort((a, b) => b.updated - a.updated)
  }

  setWorkspaces(list: WorkspaceInfo[]): void {
    this.workspaces = new Map(list.map((w) => [w.id, w]))
    for (const row of this.rows.values()) this.fillWorkspace(row)
  }

  workspace(id: string | null | undefined): WorkspaceInfo | undefined {
    return id ? this.workspaces.get(id) : undefined
  }

  /** An agent's state changed (the agent.status.changed event, or a row from agents.list). */
  update(p: {
    terminalId?: string | null
    paneKey?: string | null
    workspaceId?: string | null
    title?: string | null
    agent?: string | null
    state: AgentState
    stateStartedAt?: number | null
    sessionId?: string | null
  }): AgentRow | undefined {
    const key = p.terminalId || p.paneKey
    if (!key) return undefined
    const now = this.now()
    // An event may name the pane before Orca names its terminal: carry that row over.
    let row = this.rows.get(key) ?? (p.paneKey ? this.rows.get(p.paneKey) : undefined)
    if (row && row.key !== key) this.rows.delete(row.key)
    const since = p.stateStartedAt && p.stateStartedAt > 0 ? p.stateStartedAt : now
    if (!row) {
      row = {
        key,
        terminalId: p.terminalId ?? null,
        workspaceId: p.workspaceId ?? null,
        workspaceName: '',
        project: '',
        branch: '',
        path: '',
        title: p.title ?? '',
        agent: p.agent ?? '',
        state: p.state,
        since,
        workStart: since,
        updated: now,
        sessionId: p.sessionId ?? null,
        tool: '',
        projectCommands: [],
        prompt: null
      }
    } else {
      const was = row.state
      if (was !== p.state) {
        row.since = since
        // A new prompt starts the clock; waiting on you or finishing keeps it.
        if (p.state === 'working' && was === 'done') row.workStart = since
        if (p.state !== 'working') row.tool = ''
        if (!needsYou(p.state)) row.prompt = null
        // Only a real change counts as recent: the 10 s rescan repeats the same state for every
        // agent, and the app picks "the latest session" by this.
        row.updated = now
      }
      row.state = p.state
      row.key = key
      if (p.terminalId) row.terminalId = p.terminalId
      if (p.workspaceId) row.workspaceId = p.workspaceId
      if (p.title) row.title = p.title
      if (p.agent) row.agent = p.agent
      if (p.sessionId) row.sessionId = p.sessionId
    }
    this.fillWorkspace(row)
    this.rows.set(key, row)
    return row
  }

  get(key: string): AgentRow | undefined {
    return this.rows.get(key)
  }

  /** The prompt read off an agent's terminal; kept only while it still waits on you. */
  setPrompt(key: string, prompt: Prompt | null): boolean {
    const row = this.rows.get(key)
    if (!row) return false
    const next = needsYou(row.state) ? prompt : null
    if (JSON.stringify(next) === JSON.stringify(row.prompt)) return false
    row.prompt = next
    return true
  }

  /** The agent.tool hooks: which tool an agent in a terminal is running (null: finished it). */
  tool(terminalId: string | undefined, tool: string | null, agent?: string): void {
    if (!terminalId) return
    const row = this.rows.get(terminalId)
    if (!row) return
    row.tool = tool ? tool.replace(/[^A-Za-z0-9_.-]/g, '') : ''
    // Running a tool means it's working, even before Orca's status catches up.
    if (tool && row.state !== 'working') {
      const was = row.state
      row.state = 'working'
      row.prompt = null
      row.since = this.now()
      if (was === 'done') row.workStart = row.since
    }
    if (agent && !row.agent) row.agent = agent
    row.updated = this.now()
  }

  /** Replaces the whole list with a fresh scan; rows it doesn't name are gone (their terminal closed). */
  reconcile(seen: Set<string>): void {
    for (const key of [...this.rows.keys()]) {
      if (!seen.has(key)) this.rows.delete(key)
    }
  }

  removeWorkspace(id: string): void {
    for (const [key, row] of this.rows) if (row.workspaceId === id) this.rows.delete(key)
  }

  setProjectCommands(workspaceId: string, names: string[]): void {
    for (const row of this.rows.values()) if (row.workspaceId === workspaceId) row.projectCommands = names
  }

  get mood(): Mood {
    const now = this.now()
    const rows = this.agents
    if (rows.some((r) => r.state === 'blocked' || r.state === 'waiting')) return 'waiting'
    if (rows.some((r) => r.state === 'working')) return 'working'
    if (rows.some((r) => r.state === 'done' && now - r.since < DONE_HOLD_MS)) return 'done'
    return 'idle'
  }

  /** The agent a jump should go to: one that needs you, else working, else the latest. */
  jumpTarget(): AgentRow | undefined {
    const rows = this.agents.filter((r) => r.terminalId)
    return (
      rows.find((r) => r.state === 'blocked' || r.state === 'waiting') ??
      rows.find((r) => r.state === 'working') ??
      rows[0]
    )
  }

  snapshot(pid: number, accepts: Action[] = ['focus', 'send']): StateFile {
    return {
      version: 1,
      protocol: 2,
      accepts,
      updated: this.now(),
      pid,
      focusedWorkspaceId: this.focusedWorkspaceId,
      focusedTerminals: this.focusedTerminals,
      mood: this.mood,
      agents: this.agents
    }
  }

  private fillWorkspace(row: AgentRow): void {
    const w = this.workspace(row.workspaceId)
    if (!w) return
    row.workspaceName = w.name
    row.project = w.project
    row.branch = w.branch
    row.path = w.path
  }
}

/** What the app may drop in the inbox. */
export type Action = 'focus' | 'send' | 'answer'

export function needsYou(state: AgentState): boolean {
  return state === 'blocked' || state === 'waiting'
}

export interface StateFile {
  version: 1
  /** 2: agents carry `prompt`, and `accepts` lists the inbox actions the plugin takes now. */
  protocol: 2
  accepts: Action[]
  updated: number
  pid: number
  focusedWorkspaceId: string | null
  focusedTerminals: string[]
  mood: Mood
  agents: AgentRow[]
}

// MARK: Status bar text

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
type Icon = 'bot' | 'activity' | 'bell' | 'check'

export function agentName(row: AgentRow): string {
  const a = row.agent.toLowerCase()
  if (!a) return 'Agent'
  if (a === 'claude') return 'Claude'
  if (a === 'codex') return 'Codex'
  return a.charAt(0).toUpperCase() + a.slice(1)
}

export function toolLabel(tool: string): string {
  switch (tool) {
    case '':
      return 'Thinking'
    case 'Bash':
    case 'BashOutput':
    case 'KillShell':
      return 'Running a command'
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return 'Editing files'
    case 'Read':
      return 'Reading files'
    case 'Grep':
    case 'Glob':
    case 'LS':
      return 'Searching the code'
    case 'WebFetch':
    case 'WebSearch':
      return 'Browsing the web'
    case 'Task':
    case 'Agent':
      return 'Running a subagent'
    case 'TodoWrite':
      return 'Planning'
    default:
      return tool.startsWith('mcp__') ? 'Using a tool' : tool
  }
}

export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
}

function where(row: AgentRow): string {
  return row.workspaceName || row.branch || row.title || ''
}

/** The status bar item. `tokens`: today's tokens, shown after the status (not while an agent needs you). */
export function statusBar(
  book: AgentBook,
  now: number,
  tokens?: TokenSummary | null
): { text: string; tone: Tone; icon: Icon; tooltip: string } {
  const bar = statusBarFor(book, now)
  const t = tokensText(tokens)
  const line = tokensTooltip(tokens)
  return {
    ...bar,
    text: t && bar.icon !== 'bell' ? `${bar.text} · ${t}` : bar.text,
    tooltip: line ? `${bar.tooltip}\n\n${line}` : bar.tooltip
  }
}

function statusBarFor(book: AgentBook, now: number): { text: string; tone: Tone; icon: Icon; tooltip: string } {
  const rows = book.agents
  const waiting = rows.filter((r) => r.state === 'blocked' || r.state === 'waiting')
  const working = rows.filter((r) => r.state === 'working')
  const tooltip =
    rows.length === 0
      ? 'Touchbar Claude: no agents running'
      : rows
          .map((r) => `${agentName(r)} · ${where(r) || r.key} · ${r.state === 'blocked' ? 'needs you' : r.state}`)
          .join('\n')
  switch (book.mood) {
    case 'waiting': {
      const r = waiting[0]
      const text = waiting.length > 1 ? `Needs you · ${waiting.length}` : `Needs you${where(r) ? ' · ' + where(r) : ''}`
      return { text, tone: 'warning', icon: 'bell', tooltip }
    }
    case 'working': {
      const r = working[0]
      let text = `${r.agent && r.agent !== 'claude' && !r.tool ? agentName(r) + ' working' : toolLabel(r.tool)} · ${duration(now - r.workStart)}`
      if (working.length > 1) text += ` · ${working.length}`
      return { text, tone: 'accent', icon: 'activity', tooltip }
    }
    case 'done': {
      const r = rows.filter((x) => x.state === 'done').sort((a, b) => b.since - a.since)[0]
      const took = r && r.since > r.workStart ? ` in ${duration(r.since - r.workStart)}` : ''
      return { text: `Done${took}`, tone: 'success', icon: 'check', tooltip }
    }
    default:
      return { text: 'Ready', tone: 'neutral', icon: 'bot', tooltip }
  }
}
