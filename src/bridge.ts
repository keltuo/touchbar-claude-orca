// The files shared with the Touchbar Claude app (Sources/Orca.swift reads and writes the other side):
//   <dir>/state.json        written here: every Orca agent and what it's doing, plus a heartbeat
//   <dir>/inbox/<id>.json   written by the app: { action: "focus" | "send" | "answer", terminalId, text?, enter?, key? }
// <dir> is ~/.claude/claudebar/orca, next to the files the Claude Code hooks write.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, watch } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StateFile } from './state.ts'

export function bridgeDir(): string {
  return process.env.TOUCHBAR_CLAUDE_BRIDGE_DIR || join(homedir(), '.claude', 'claudebar', 'orca')
}

export type InboxAction =
  | { action: 'focus'; terminalId: string }
  | { action: 'send'; terminalId: string; text: string; enter?: boolean }
  | { action: 'answer'; terminalId: string; key: string }
  | { action: 'jump' }

/** Requests older than this are dropped: the person has moved on. */
const STALE_MS = 15_000

export class Bridge {
  readonly inbox: string
  private watcher: { close(): void } | null = null
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(readonly dir: string = bridgeDir()) {
    this.inbox = join(dir, 'inbox')
  }

  writeState(state: StateFile): void {
    mkdirSync(this.dir, { recursive: true })
    const file = join(this.dir, 'state.json')
    const tmp = `${file}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(state))
    renameSync(tmp, file) // atomic: the app never reads half a file
  }

  /** Marks the bridge closed (Orca quitting or the plugin turned off), so the app stops counting on it. */
  clearState(): void {
    try {
      unlinkSync(join(this.dir, 'state.json'))
    } catch {
      // already gone
    }
  }

  /** Calls `handle` for each request the app drops in the inbox, oldest first, then deletes it. */
  listen(handle: (a: InboxAction) => void | Promise<void>, log: (m: string) => void): void {
    mkdirSync(this.inbox, { recursive: true })
    let busy = false
    const drain = async () => {
      if (busy) return
      busy = true
      try {
        for (const a of this.take(log)) {
          try {
            await handle(a)
          } catch (e) {
            log(`inbox ${a.action} failed: ${e instanceof Error ? e.message : String(e)}`)
          }
        }
      } finally {
        busy = false
      }
    }
    const noWatch = (e: unknown) => {
      log(`cannot watch ${this.inbox} (${e instanceof Error ? e.message : String(e)}); checking every second instead`)
      this.watcher?.close()
      this.watcher = null
    }
    try {
      const w = watch(this.inbox, () => void drain())
      w.on('error', noWatch) // reported later, e.g. EMFILE: without a listener it would crash the worker
      this.watcher = w
    } catch (e) {
      noWatch(e)
    }
    // fs.watch can miss events (sleep, renames) or be unavailable: check every second too.
    this.timer = setInterval(() => void drain(), 1000)
    void drain()
  }

  close(): void {
    this.watcher?.close()
    if (this.timer) clearInterval(this.timer)
    this.watcher = null
    this.timer = null
  }

  private take(log: (m: string) => void): InboxAction[] {
    if (!existsSync(this.inbox)) return []
    const out: { at: number; a: InboxAction }[] = []
    for (const name of readdirSync(this.inbox).sort()) {
      if (!name.endsWith('.json')) continue
      const file = join(this.inbox, name)
      let raw = ''
      try {
        raw = readFileSync(file, 'utf8')
        unlinkSync(file)
      } catch {
        continue // the app is still writing it, or another drain took it
      }
      try {
        const o = JSON.parse(raw) as { at?: number } & Record<string, unknown>
        const at = typeof o.at === 'number' ? o.at : 0
        if (Date.now() - at > STALE_MS) continue
        const a = parseAction(o)
        if (a) out.push({ at, a })
      } catch {
        log(`ignored a malformed inbox file ${name}`)
      }
    }
    return out.sort((x, y) => x.at - y.at).map((x) => x.a)
  }
}

export function parseAction(o: Record<string, unknown>): InboxAction | null {
  const terminalId = typeof o.terminalId === 'string' ? o.terminalId : ''
  switch (o.action) {
    case 'focus':
      return terminalId ? { action: 'focus', terminalId } : null
    case 'send': {
      const text = typeof o.text === 'string' ? o.text : ''
      // Only slash commands: the app never types anything else, so nothing else is accepted.
      if (!terminalId || !/^\/[A-Za-z0-9_.:-]{1,120}$/.test(text)) return null
      return { action: 'send', terminalId, text, enter: o.enter === true }
    }
    case 'answer': {
      // A choice in a permission prompt: one digit. The worker also checks the prompt offers it.
      const key = typeof o.key === 'string' ? o.key : ''
      return terminalId && /^[1-9]$/.test(key) ? { action: 'answer', terminalId, key } : null
    }
    case 'jump':
      return { action: 'jump' }
    default:
      return null
  }
}

/** Names of the project's own slash commands and skills, like the Claude Code hook lists them. */
export function projectCommands(path: string): string[] {
  if (!path) return []
  const names: string[] = []
  const claude = join(path, '.claude')
  try {
    for (const f of readdirSync(join(claude, 'commands'))) if (f.endsWith('.md')) names.push(f.slice(0, -3))
  } catch {
    // none
  }
  try {
    for (const d of readdirSync(join(claude, 'skills'))) {
      if (existsSync(join(claude, 'skills', d, 'SKILL.md'))) names.push(d)
    }
  } catch {
    // none
  }
  return names.filter((n) => /^[A-Za-z0-9_.:-]+$/.test(n)).sort()
}
