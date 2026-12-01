// Today's tokens, from Orca's Agent Session History (agent.listSessions, capability history:read).
// Orca gives each session's token total, not a total per day, so "today" means the sessions that
// were active since midnight, counted whole. The status bar says so in its tooltip.
// Pure logic: src/worker.ts fetches the sessions.

export interface SessionRow {
  agent: string
  updatedAt: number
  totalTokens: number
}

export interface TokenSummary {
  total: number
  sessions: number
  /** Tokens per agent ("claude", "codex"...), largest first. */
  byAgent: { agent: string; tokens: number }[]
  /** Orca listed only part of the history, so the total may be low. */
  truncated: boolean
}

/** Local midnight of the day `now` falls in. */
export function startOfDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Orca's times are in milliseconds; accept seconds too, should a host send them. */
function ms(t: number): number {
  return t > 0 && t < 1e12 ? t * 1000 : t
}

export function summarize(rows: readonly SessionRow[], now: number, truncated = false): TokenSummary {
  const since = startOfDay(now)
  const per = new Map<string, number>()
  let total = 0
  let sessions = 0
  for (const r of rows) {
    if (ms(r.updatedAt) < since || !(r.totalTokens > 0)) continue
    total += r.totalTokens
    sessions += 1
    const a = (r.agent || 'agent').toLowerCase()
    per.set(a, (per.get(a) ?? 0) + r.totalTokens)
  }
  const byAgent = [...per].map(([agent, tokens]) => ({ agent, tokens })).sort((x, y) => y.tokens - x.tokens)
  return { total, sessions, byAgent, truncated }
}

/** 950, 12.3k, 1.2M, 3.4B */
export function formatTokens(n: number): string {
  const f = (v: number, unit: string) => `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}${unit}`
  if (n < 1000) return String(Math.max(0, Math.round(n)))
  if (n < 1e6) return f(n / 1e3, 'k')
  if (n < 1e9) return f(n / 1e6, 'M')
  return f(n / 1e9, 'B')
}

function agentLabel(a: string): string {
  if (a === 'claude') return 'Claude'
  if (a === 'codex') return 'Codex'
  return a.charAt(0).toUpperCase() + a.slice(1)
}

/** "1.2M tok" for the status bar, or '' when there is nothing today. */
export function tokensText(s: TokenSummary | null | undefined): string {
  return s && s.total > 0 ? `${formatTokens(s.total)} tok` : ''
}

/** The tooltip line: "Today: 1.2M tokens in 6 sessions (Claude 1M, Codex 200k)". */
export function tokensTooltip(s: TokenSummary | null | undefined): string {
  if (!s || s.total === 0) return ''
  const parts = s.byAgent.map((x) => `${agentLabel(x.agent)} ${formatTokens(x.tokens)}`).join(', ')
  const n = s.sessions === 1 ? '1 session' : `${s.sessions} sessions`
  return `Today: ${formatTokens(s.total)} tokens in ${n} active since midnight (${parts})${s.truncated ? ', at least' : ''}`
}
