// Runs src/worker.ts over a mock Orca host, with the bridge in a temporary folder.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { parseAction } from './bridge.ts'
import { parsePrompt } from './prompt.ts'
import { AgentBook, statusBar } from './state.ts'
import { formatTokens, startOfDay, summarize } from './usage.ts'
import * as main from './worker.ts'

const caps = ['agent:read', 'workspace:read', 'workspace:write', 'terminal:send', 'terminal:read', 'settings:own', 'history:read']
const events = ['agent.status.changed', 'workspace.changed', 'workspace.removed']
const hooks = ['agent.tool.before', 'agent.tool.after']
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

function withBridge(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tbc-'))
  process.env.TOUCHBAR_CLAUDE_BRIDGE_DIR = dir
  return dir
}

const readState = (dir: string) => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'))

test('writes every agent Orca reports to state.json, with its workspace', async () => {
  const dir = withBridge()
  const host = mockHost({
    capabilities: caps,
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'w1', kind: 'worktree', name: 'fix-login', project: 'shop', path: '/tmp/none', branch: 'fix/login', hostId: 'local', status: { state: 'working', unread: false, terminalCount: 1, lastActivityAt: 1 } }
        ],
        truncated: false
      },
      'agents.list': { agents: [{ terminalId: 't1', title: 'claude', agent: 'claude', state: 'working', stateStartedAt: Date.now() - 5000, sessionId: 's1' }] }
    }
  })
  const worker = await mountWorker(main, { host, events, hooks })
  await wait(300)
  let s = readState(dir)
  assert.equal(s.mood, 'working')
  assert.equal(s.agents.length, 1)
  assert.equal(s.agents[0].terminalId, 't1')
  assert.equal(s.agents[0].workspaceName, 'fix-login')
  assert.equal(s.agents[0].branch, 'fix/login')
  assert.equal(s.agents[0].sessionId, 's1')

  await worker.hooks.fire('agent.tool.before', { agent: 'claude', workspaceId: 'w1', terminalId: 't1', tool: 'Bash', input: {} })
  await wait(300)
  s = readState(dir)
  assert.equal(s.agents[0].tool, 'Bash')

  await worker.emit('agent.status.changed', { workspaceId: 'w1', workspaceListId: 'w1', paneKey: 'p1', terminalId: 't1', title: 'claude', state: 'blocked', receivedAt: Date.now() })
  await wait(300)
  s = readState(dir)
  assert.equal(s.mood, 'waiting')
  assert.equal(s.agents[0].state, 'blocked')
  assert.equal(s.agents[0].tool, '')

  await worker.deactivate()
  assert.equal(readdirSync(dir).includes('state.json'), false, 'state.json is removed when the plugin stops')
  rmSync(dir, { recursive: true, force: true })
})

test('carries out focus and slash-command requests from the Touch Bar app', async () => {
  const dir = withBridge()
  const host = mockHost({
    capabilities: caps,
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': { agents: [] },
      'terminal.focus': { focused: true },
      'terminal.sendText': { accepted: true }
    }
  })
  const worker = await mountWorker(main, { host, events, hooks })
  mkdirSync(join(dir, 'inbox'), { recursive: true })
  writeFileSync(join(dir, 'inbox', '1.json'), JSON.stringify({ action: 'focus', terminalId: 't9', at: Date.now() }))
  writeFileSync(join(dir, 'inbox', '2.json'), JSON.stringify({ action: 'send', terminalId: 't9', text: '/compact', enter: true, at: Date.now() + 1 }))
  writeFileSync(join(dir, 'inbox', '3.json'), JSON.stringify({ action: 'send', terminalId: 't9', text: 'rm -rf ~', at: Date.now() + 2 }))
  await wait(1500)
  const calls = host.calls.filter((c: { method: string }) => c.method === 'terminal.focus' || c.method === 'terminal.sendText')
  assert.deepEqual(
    calls.map((c: { method: string; params: unknown }) => [c.method, c.params]),
    [
      ['terminal.focus', { terminalId: 't9' }],
      ['terminal.sendText', { terminalId: 't9', text: '/compact', enter: true }]
    ]
  )
  assert.deepEqual(readdirSync(join(dir, 'inbox')), [])
  await worker.deactivate()
  rmSync(dir, { recursive: true, force: true })
})

test('accepts only slash commands from the inbox', () => {
  assert.deepEqual(parseAction({ action: 'send', terminalId: 't', text: '/acme:deploy-staging' }), {
    action: 'send',
    terminalId: 't',
    text: '/acme:deploy-staging',
    enter: false
  })
  assert.equal(parseAction({ action: 'send', terminalId: 't', text: '/x; rm -rf /' }), null)
  assert.equal(parseAction({ action: 'send', terminalId: 't', text: 'hello' }), null)
  assert.equal(parseAction({ action: 'focus' }), null)
  assert.equal(parseAction({ action: 'nope', terminalId: 't' }), null)
})

test('status bar follows the most urgent agent, and Done fades back to Ready', () => {
  let now = 1_000_000
  const book = new AgentBook(() => now)
  assert.equal(statusBar(book, now).text, 'Ready')
  book.update({ terminalId: 'a', state: 'working', agent: 'claude', stateStartedAt: now - 65_000 })
  book.tool('a', 'Edit')
  assert.equal(statusBar(book, now).text, 'Editing files · 1m 5s')
  book.update({ terminalId: 'b', state: 'waiting', agent: 'codex' })
  assert.equal(statusBar(book, now).tone, 'warning')
  book.update({ terminalId: 'b', state: 'done' })
  book.update({ terminalId: 'a', state: 'done' })
  assert.equal(book.mood, 'done')
  assert.match(statusBar(book, now).text, /^Done in 1m 5s$/)
  now += 61_000
  assert.equal(book.mood, 'idle')
  assert.equal(book.jumpTarget()?.terminalId, 'a')
})

test('a rescan repeating the same state does not make an agent look recent', () => {
  let now = 1_000_000
  const book = new AgentBook(() => now)
  book.update({ terminalId: 'old', state: 'done' })
  now += 1000
  book.update({ terminalId: 'new', state: 'done' })
  now += 10_000
  book.update({ terminalId: 'old', state: 'done' }) // the rescan
  book.update({ terminalId: 'new', state: 'done' })
  assert.deepEqual(book.agents.map((r) => r.key), ['new', 'old'])
  assert.equal(book.agents[1].updated, 1_000_000)
})

// What Claude Code draws when it asks to run a command (boxed style of older versions, with colour).
const BOXED_PROMPT = [
  '╭───────────────────────────────────────────────────────────╮',
  '│ Bash command                                              │',
  '│                                                           │',
  '│   ls -la                                                  │',
  '│   List files in the current directory                     │',
  '│                                                           │',
  '│ Do you want to proceed?                                   │',
  '│ \x1b[36m❯ 1. Yes\x1b[39m                                                │',
  "│   2. Yes, and don't ask again for ls commands in /tmp/x   │",
  '│   3. No, and tell Claude what to do differently (esc)     │',
  '╰───────────────────────────────────────────────────────────╯'
]
// The unboxed style of newer versions.
const PLAIN_PROMPT = [
  ' Edit file',
  ' src/app.ts',
  ' Do you want to make this edit to app.ts?',
  ' › 1. Yes',
  '   2. Yes, allow all edits during this session (shift+tab)',
  '   3. No (esc)',
  ''
]

test('reads the choices of a permission prompt', () => {
  assert.deepEqual(parsePrompt(BOXED_PROMPT), {
    question: 'Do you want to proceed?',
    options: [
      { key: '1', label: 'Yes', short: 'Yes' },
      { key: '2', label: "Yes, and don't ask again for ls commands in /tm…", short: 'Always' }, // clipped to 48
      { key: '3', label: 'No, and tell Claude what to do differently', short: 'No' }
    ]
  })
  const plain = parsePrompt(PLAIN_PROMPT)
  assert.equal(plain?.question, 'Do you want to make this edit to app.ts?')
  assert.deepEqual(plain?.options.map((o) => o.short), ['Yes', 'Always', 'No'])
  const two = parsePrompt(['Do you want to proceed?', '❯ 1. Yes', '  2. No'])
  assert.deepEqual(two?.options.map((o) => o.short), ['Yes', 'No'])
})

test('a numbered list in the agent\'s reply is not a prompt', () => {
  assert.equal(parsePrompt(['Here is the plan:', '1. Add the route', '2. Write the test', '3. Ship it', '> ']), null)
  assert.equal(parsePrompt(['❯ 2. Yes', '  3. No']), null, 'must start at 1')
  assert.equal(parsePrompt([]), null)
})

function promptHost(screen: string[], settings: Record<string, boolean> = {}) {
  return mockHost({
    capabilities: caps,
    settings,
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': { agents: [{ terminalId: 't1', title: 'claude', agent: 'claude', state: 'blocked', stateStartedAt: Date.now(), sessionId: 's1' }] },
      'terminal.read': { lines: screen, truncated: false },
      'terminal.sendText': { accepted: true }
    }
  })
}

const sent = (host: { calls: readonly { method: string; params: unknown }[] }) =>
  host.calls.filter((c) => c.method === 'terminal.sendText').map((c) => c.params)

async function answerFromInbox(dir: string, key: string) {
  mkdirSync(join(dir, 'inbox'), { recursive: true })
  writeFileSync(join(dir, 'inbox', `${Date.now()}-${key}.json`), JSON.stringify({ action: 'answer', terminalId: 't1', key, at: Date.now() }))
  await wait(1500)
}

test('answers a permission prompt from the Touch Bar, only with a choice it offers', async () => {
  const dir = withBridge()
  const host = promptHost(BOXED_PROMPT)
  const worker = await mountWorker(main, { host, events, hooks })
  await wait(400)
  const s = readState(dir)
  assert.equal(s.protocol, 2)
  assert.deepEqual(s.accepts, ['focus', 'send', 'answer'])
  assert.deepEqual(s.agents[0].prompt.options.map((o: { short: string }) => o.short), ['Yes', 'Always', 'No'])

  await answerFromInbox(dir, '7') // not offered
  assert.deepEqual(sent(host), [])
  await answerFromInbox(dir, '1')
  assert.deepEqual(sent(host), [{ terminalId: 't1', text: '1', enter: false }])
  await wait(300)
  assert.equal(readState(dir).agents[0].prompt, null, 'answered: the buttons go away')
  await worker.deactivate()
  rmSync(dir, { recursive: true, force: true })
})

test('does not type a choice once the prompt has left the screen', async () => {
  const dir = withBridge()
  const host = promptHost(BOXED_PROMPT)
  const worker = await mountWorker(main, { host, events, hooks })
  await wait(400)
  host.respond('terminal.read', { lines: ['> '], truncated: false }) // answered by hand meanwhile
  await answerFromInbox(dir, '1')
  assert.deepEqual(sent(host), [])
  await worker.deactivate()
  rmSync(dir, { recursive: true, force: true })
})

test('settings turn off answers, slash commands and the status bar item', async () => {
  const dir = withBridge()
  const host = promptHost(BOXED_PROMPT, { answerPrompts: false, sendCommands: false, showStatusBar: false })
  const worker = await mountWorker(main, { host, events, hooks })
  await wait(400)
  assert.deepEqual(readState(dir).accepts, ['focus'])
  await answerFromInbox(dir, '1')
  writeFileSync(join(dir, 'inbox', 'x.json'), JSON.stringify({ action: 'send', terminalId: 't1', text: '/compact', at: Date.now() }))
  await wait(1500)
  assert.deepEqual(sent(host), [])
  const bar = host.calls.filter((c: { method: string }) => c.method === 'statusBar.update').pop()
  assert.equal((bar?.params as { visible?: boolean })?.visible, false)
  await worker.deactivate()
  rmSync(dir, { recursive: true, force: true })
})

test('sums the tokens of the sessions active since midnight, per agent', () => {
  const now = new Date(2026, 11, 1, 15, 0).getTime()
  const midnight = startOfDay(now)
  const s = summarize(
    [
      { agent: 'claude', updatedAt: now - 60_000, totalTokens: 900_000 },
      { agent: 'codex', updatedAt: midnight + 1, totalTokens: 250_000 },
      { agent: 'claude', updatedAt: Math.floor((now - 3_600_000) / 1000), totalTokens: 100_000 }, // seconds
      { agent: 'claude', updatedAt: midnight - 1, totalTokens: 5_000_000 }, // yesterday
      { agent: 'claude', updatedAt: now, totalTokens: 0 }
    ],
    now
  )
  assert.equal(s.total, 1_250_000)
  assert.equal(s.sessions, 3)
  assert.deepEqual(s.byAgent, [{ agent: 'claude', tokens: 1_000_000 }, { agent: 'codex', tokens: 250_000 }])
  assert.deepEqual([950, 12_345, 1_250_000, 340_000_000, 3.4e9].map(formatTokens), ['950', '12.3k', '1.3M', '340M', '3.4B'])
})

test('the status bar shows today\'s tokens, but not while an agent needs you', () => {
  const now = Date.now()
  const book = new AgentBook(() => now)
  const tokens = summarize([{ agent: 'claude', updatedAt: now, totalTokens: 1_200_000 }], now)
  const ready = statusBar(book, now, tokens)
  assert.equal(ready.text, 'Ready · 1.2M tok')
  assert.match(ready.tooltip, /Today: 1.2M tokens in 1 session active since midnight \(Claude 1.2M\)/)
  book.update({ terminalId: 'a', state: 'blocked' })
  assert.equal(statusBar(book, now, tokens).text, 'Needs you')
  assert.equal(statusBar(book, now, null).tooltip.includes('Today'), false)
})

test('the worker reads the session history for the status bar, and stops when turned off', async () => {
  const dir = withBridge()
  const now = Date.now()
  const host = mockHost({
    capabilities: caps,
    results: {
      'workspace.list': { workspaces: [], truncated: false },
      'agents.list': { agents: [] },
      'agent.listSessions': {
        sessions: [{ sessionId: 's', agent: 'codex', title: 't', workspaceId: null, hostId: 'local', branch: null, createdAt: now, updatedAt: now, messageCount: 4, totalTokens: 42_000, running: false }],
        truncated: false
      }
    }
  })
  const worker = await mountWorker(main, { host, events, hooks })
  await wait(400)
  const last = () => host.calls.filter((c: { method: string }) => c.method === 'statusBar.update').pop()?.params as { text?: string }
  assert.equal(last()?.text, 'Ready · 42k tok')
  await worker.deactivate()

  const off = mockHost({ capabilities: caps, settings: { showTokens: false }, results: { 'workspace.list': { workspaces: [], truncated: false }, 'agents.list': { agents: [] } } })
  const w2 = await mountWorker(main, { host: off, events, hooks })
  await wait(400)
  assert.equal(off.calls.some((c: { method: string }) => c.method === 'agent.listSessions'), false)
  await w2.deactivate()
  rmSync(dir, { recursive: true, force: true })
})
