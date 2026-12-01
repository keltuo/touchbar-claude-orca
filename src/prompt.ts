// Reads a permission prompt ("Do you want to proceed?  ❯ 1. Yes  2. Yes, and don't ask again…  3. No")
// off the bottom of an agent's terminal, so the Touch Bar can offer the same choices.
// Pure text work: the worker passes what terminal.read returned.

export interface PromptOption {
  /** What to type to pick it: "1", "2"... */
  key: string
  /** The choice as the agent words it (shortened). */
  label: string
  /** A word or two for a Touch Bar button: "Yes", "Always", "No". */
  short: string
}

export interface Prompt {
  question: string
  options: PromptOption[]
}

// Colour and cursor escapes, and the OSC title sequences terminals carry.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g
// Frame characters of the boxed prompt older Claude Code versions draw.
const BOX = /[│┃║╭╮╰╯┌┐└┘─━═╔╗╚╝]/g
// "❯ 1. Yes", "  2. Yes, and don't ask again", "› 3) No"
const OPTION = /^([❯›>▸➜]\s*)?([1-9])[.)]\s+(\S.*)$/

export function cleanLine(line: string): string {
  return line.replace(ANSI, '').replace(BOX, ' ').replace(/\s+/g, ' ').trim()
}

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s
}

export function shortLabel(label: string): string {
  const l = label.toLowerCase()
  if (/^yes\b/.test(l)) {
    return /don.t ask again|always|allow all|for this session|this session/.test(l) ? 'Always' : 'Yes'
  }
  if (/^no\b/.test(l)) return 'No'
  return clip(label.replace(/\s*\(esc\)\s*$/i, ''), 14)
}

/**
 * The prompt at the bottom of the terminal, or null when there is none. Only a list of choices
 * numbered from 1, at least two, with the selection marker (❯) on one of them, counts: a numbered
 * list in the agent's own reply has no marker.
 */
export function parsePrompt(lines: readonly string[]): Prompt | null {
  const clean = lines.map(cleanLine)
  // The last option line on screen; prompts sit at the bottom, under the transcript.
  let last = -1
  for (let i = clean.length - 1; i >= 0 && i >= clean.length - 30; i--) {
    if (OPTION.test(clean[i])) {
      last = i
      break
    }
  }
  if (last < 0) return null
  const options: PromptOption[] = []
  let marked = false
  let first = last
  for (let i = last; i >= 0 && i > last - 14; i--) {
    const m = clean[i].match(OPTION)
    if (!m) continue // a wrapped label, or a blank line between choices
    if (m[1]) marked = true
    const label = clip(m[3].replace(/\s*\(esc\)\s*$/i, ''), 48)
    options.unshift({ key: m[2], label, short: shortLabel(m[3]) })
    first = i
    if (m[2] === '1') break
  }
  if (!marked || options.length < 2 || options[0].key !== '1') return null
  if (options.some((o, i) => o.key !== String(i + 1))) return null
  // The question: the nearest text above the choices ("Do you want to proceed?").
  let question = ''
  for (let i = first - 1; i >= 0 && i >= first - 4; i--) {
    if (clean[i]) {
      question = clip(clean[i], 80)
      break
    }
  }
  return { question, options }
}
