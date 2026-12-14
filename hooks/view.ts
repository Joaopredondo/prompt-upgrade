// What the pane shows, as rows of plain segments sized to the pane's width: no row is wider than
// the columns it is given, so nothing wraps. Pure: the render hook turns the rows into elements.
import type { Flow, Upgrade } from '../types'
import { countWords } from './logic'

export const GOLD = '#F2C46D'
export const HAIR = '#262B33'
export const MUTED = '#7D8590'
export const TEXT = '#E6EDF3'
export const GREEN = '#3DD68C'
export const AMBER = '#E3B341'
/** The dark text of a gold chip. */
export const INK = '#0D1117'

export const TITLE = 'PROMPT UPGRADE'
/** From this width the review's two cards stand side by side; below it they stack. */
export const SIDE_BY_SIDE = 72

export type TextSeg = { kind: 'text'; text: string; color: string; bg?: string; isBold?: boolean }
/** A chip (`gold`, `slate`), plain muted text (`quiet`) or a list row (`row`, its `note` drawn muted after the label). */
export type ButtonSeg = { kind: 'button'; key: string; label: string; look: 'gold' | 'slate' | 'quiet' | 'row'; note?: string }
/** A one-line text field; it has its row to itself. */
export type InputSeg = { kind: 'input'; key: string; placeholder: string; submit: string }
export type Seg = TextSeg | ButtonSeg | InputSeg
export type Row = Seg[]

const t = (text: string, color: string = TEXT, more: { bg?: string; isBold?: boolean } = {}): TextSeg => ({ kind: 'text', text, color, ...more })
const button = (key: string, label: string, look: ButtonSeg['look'], note?: string): ButtonSeg =>
  note === undefined ? { kind: 'button', key, label, look } : { kind: 'button', key, label, look, note }

export const widthOf = (text: string): number => [...text].length

export function segWidth(seg: Seg): number {
  if (seg.kind === 'text') return widthOf(seg.text)
  if (seg.kind === 'input') return 0
  const chrome = seg.look === 'gold' || seg.look === 'slate' ? 2 : 0
  return widthOf(seg.label) + chrome + widthOf(seg.note ?? '')
}

export const rowWidth = (row: Row): number => row.reduce((sum, seg) => sum + segWidth(seg), 0)

/** Cuts a text to a width, an ellipsis standing for what was cut. */
export function fit(text: string, width: number): string {
  const chars = [...text]
  if (chars.length <= width) return text
  return width <= 1 ? chars.slice(0, Math.max(0, width)).join('') : `${chars.slice(0, width - 1).join('')}…`
}

const pad = (text: string, width: number): string => {
  const cut = fit(text, width)
  return cut + ' '.repeat(Math.max(0, width - widthOf(cut)))
}

/** Word-wraps a text to a width, its own line breaks kept and a word longer than the width broken. */
export function wrap(text: string, width: number): string[] {
  const room = Math.max(1, width)
  const lines: string[] = []
  for (const paragraph of text.replace(/\r/g, '').replace(/\t/g, '  ').split('\n')) {
    let line = ''
    for (const word of paragraph.split(' ')) {
      if (word === '') continue
      let rest = word
      while (widthOf(rest) > room) {
        if (line !== '') {
          lines.push(line)
          line = ''
        }
        const chars = [...rest]
        lines.push(chars.slice(0, room).join(''))
        rest = chars.slice(room).join('')
      }
      if (rest === '') continue
      if (line === '') line = rest
      else if (widthOf(line) + 1 + widthOf(rest) <= room) line += ` ${rest}`
      else {
        lines.push(line)
        line = rest
      }
    }
    lines.push(line)
  }
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

const DIGITS: Record<string, readonly [string, string, string]> = {
  '0': ['┏━┓', '┃ ┃', '┗━┛'],
  '1': [' ┓ ', ' ┃ ', ' ╹ '],
  '2': ['╺━┓', '┏━┛', '┗━╸'],
  '3': ['╺━┓', '╺━┫', '╺━┛'],
  '4': ['╻ ╻', '┗━┫', '  ╹'],
  '5': ['┏━╸', '┗━┓', '╺━┛'],
  '6': ['┏━╸', '┣━┓', '┗━┛'],
  '7': ['╺━┓', '  ┃', '  ╹'],
  '8': ['┏━┓', '┣━┫', '┗━┛'],
  '9': ['┏━┓', '┗━┫', '╺━┛'],
}

/** A whole number three rows tall, in heavy box-drawing characters. */
export function big(value: number): [string, string, string] {
  const digits = [...String(Math.max(0, Math.floor(value)))].map(digit => DIGITS[digit] ?? DIGITS['0']!)
  return [0, 1, 2].map(at => digits.map(digit => digit[at]).join(' ')) as [string, string, string]
}

type Line = { text: string; color?: string }

// A rounded frame of exactly `width` columns around the lines, its title set into the top edge.
function card(title: string, lines: readonly Line[], width: number, border: string, titleColor: string = MUTED): Row[] {
  const inner = Math.max(1, width - 4)
  const label = fit(title, Math.max(0, width - 6))
  const top: Row =
    label === ''
      ? [t(`╭${'─'.repeat(Math.max(0, width - 2))}╮`, border)]
      : [t('╭─ ', border), t(label, titleColor, { isBold: true }), t(` ${'─'.repeat(Math.max(0, width - 5 - widthOf(label)))}╮`, border)]
  const body = lines.map((line): Row => [t('│ ', border), t(pad(line.text, inner), line.color ?? TEXT), t(' │', border)])
  return [top, ...body, [t(`╰${'─'.repeat(Math.max(0, width - 2))}╯`, border)]]
}

const plain = (text: string, width: number, max = 400): Line[] => {
  const lines = wrap(text, Math.max(1, width - 4))
  if (lines.length <= max) return lines.map(line => ({ text: line }))
  return [...lines.slice(0, max - 1).map(line => ({ text: line })), { text: `… ${lines.length - max + 1} more lines`, color: MUTED }]
}

// Two blocks of rows side by side, the shorter one filled with blank rows of its width.
function beside(left: Row[], leftWidth: number, right: Row[], rightWidth: number, gap: number): Row[] {
  const rows: Row[] = []
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    rows.push([...(left[at] ?? [t(' '.repeat(leftWidth))]), t(' '.repeat(gap)), ...(right[at] ?? [t(' '.repeat(rightWidth))])])
  }
  return rows
}

// Buttons laid out left to right, a new row starting where the next one would not fit.
function pack(buttons: readonly ButtonSeg[], width: number, indent = 0): Row[] {
  const start = (): Row => (indent > 0 ? [t(' '.repeat(indent))] : [])
  const rows: Row[] = []
  let row = start()
  let used = indent
  for (const one of buttons) {
    const chrome = one.look === 'gold' || one.look === 'slate' ? 2 : 0
    const sized: ButtonSeg = { ...one, label: fit(one.label, Math.max(1, width - indent - chrome)) }
    const size = segWidth(sized)
    if (used > indent && used + 1 + size > width) {
      rows.push(row)
      row = start()
      used = indent
    }
    if (used > indent) {
      row.push(t(' '))
      used += 1
    }
    row.push(sized)
    used += size
  }
  if (used > indent) rows.push(row)
  return rows
}

const heading = (label: string, width: number): Row => {
  const name = fit(label, width)
  const rest = width - widthOf(name)
  return rest > 0 ? [t(name, MUTED), t(` ${'─'.repeat(rest - 1)}`, HAIR)] : [t(name, MUTED)]
}

const paragraph = (text: string, width: number, color: string): Row[] => wrap(text, width).map(line => [t(line, color)])

function header(width: number): Row[] {
  const title = fit(TITLE, width)
  const rule = Math.min(widthOf(title), width)
  const gold = t('━'.repeat(rule), GOLD)
  return [[t(title, TEXT, { isBold: true })], width > rule ? [gold, t('─'.repeat(width - rule), HAIR)] : [gold], []]
}

const TRACKED = ['reading', 'questions', 'rewriting', 'review'] as const
const LABELS = [
  { names: ['Your prompt', 'Questions', 'Rewrite', 'Review'], gap: ' ── ' },
  { names: ['Your prompt', 'Questions', 'Rewrite', 'Review'], gap: '  ' },
  { names: ['Prompt', 'Ask', 'Write', 'Review'], gap: ' ' },
] as const

/** Which of the four steps is current (0 to 3), or -1 where the pane shows no tracker. */
export function currentStep(flow: Flow): number {
  if (flow.step === 'error') return flow.failedAt === 'rewrite' ? 2 : 0
  return TRACKED.indexOf(flow.step as (typeof TRACKED)[number])
}

// Your prompt, Questions, Rewrite, Review: a green check on the finished steps, the current one gold, the rest muted.
function tracker(flow: Flow, width: number): Row {
  const current = currentStep(flow)
  const accent = flow.step === 'error' ? AMBER : GOLD
  for (const { names, gap } of LABELS) {
    const row: Row = []
    names.forEach((name, at) => {
      if (at > 0) row.push(t(gap, HAIR))
      if (at < current) row.push(t('✓ ', GREEN), t(name, TEXT))
      else if (at === current) row.push(t(`${at + 1} ${name}`, accent, { isBold: true }))
      else row.push(t(`${at + 1} ${name}`, MUTED))
    })
    if (rowWidth(row) <= width) return row
  }
  return [t(fit(`${current + 1}/4 ${LABELS[0].names[current] ?? ''}`, width), accent, { isBold: true })]
}

function reading(flow: Flow, width: number, status: string): Row[] {
  return [...card('YOUR PROMPT', plain(flow.original, width, 14), width, HAIR), [], ...paragraph(status, width, MUTED), [], ...pack([button('cancel', 'Cancel', 'quiet')], width)]
}

function questions(flow: Flow, width: number): Row[] {
  const rows: Row[] = [heading('QUESTIONS', width), []]
  const room = Math.max(1, width - 4)
  flow.questions.forEach((question, at) => {
    const answer = flow.answers[at] ?? { state: 'open', text: '' }
    const badge =
      answer.state === 'answered' ? t(' ✓ ', GREEN, { isBold: true }) : answer.state === 'skipped' ? t(' – ', MUTED) : t(` ${at + 1} `, INK, { bg: GOLD, isBold: true })
    const lines = wrap(question.text, room)
    lines.forEach((line, row) => rows.push([row === 0 ? badge : t('   '), t(' '), t(line, answer.state === 'open' ? TEXT : MUTED)]))
    if (answer.state === 'open') {
      const chips = question.options.map((option, choice) => button(`opt:${at}:${choice}`, option, 'slate'))
      rows.push(...pack([...chips, button(`other:${at}`, 'Other (type it)', 'slate'), button(`skip:${at}`, 'Skip', 'quiet')], width, 4))
      if (flow.otherAt === at) rows.push([{ kind: 'input', key: `typed:${at}`, placeholder: 'Type your answer', submit: 'save' }])
    } else {
      const said = answer.state === 'answered' ? t(fit(answer.text, Math.max(1, room - 8)), GREEN) : t('Skipped', MUTED)
      rows.push([t('    '), said, t('  '), button(`reopen:${at}`, 'Change', 'quiet')])
    }
    rows.push([])
  })
  const settled = flow.answers.filter(answer => answer.state === 'answered').length
  rows.push([t(fit(`${settled} of ${flow.questions.length} answered`, width), MUTED)])
  const main = width >= 36 ? 'Skip the rest, upgrade now' : 'Upgrade now'
  rows.push(...pack([button('upgrade-now', main, 'gold'), button('cancel', 'Cancel', 'quiet')], width))
  return rows
}

// The review's numbers: three rounded tiles of big digits where they fit, one compact line where they do not.
// The third is the level when the generator gave one, else the count of details added (an upgrade from 0.1).
function numbers(before: number, after: number, added: number, width: number, level = 0): Row[] {
  const tile = Math.floor((width - 4) / 3)
  const inner = tile - 4
  const third = level > 0 ? { value: level, color: GREEN, long: 'LEVEL (1-3)', short: 'LEVEL' } : { value: added, color: GREEN, long: 'DETAILS ADDED', short: 'ADDED' }
  const tiles = [
    { value: before, color: TEXT, long: 'WORDS BEFORE', short: 'BEFORE' },
    { value: after, color: GOLD, long: 'WORDS AFTER', short: 'AFTER' },
    third,
  ]
  const widest = Math.max(...tiles.map(one => widthOf(big(one.value)[0])))
  if (inner >= Math.max(widest, 6)) {
    const drawn = tiles.map(one => {
      const digits = big(one.value).map(line => ({ text: line, color: one.color }))
      return card('', [...digits, { text: inner >= widthOf(one.long) ? one.long : one.short, color: MUTED }], tile, HAIR)
    })
    return beside(beside(drawn[0]!, tile, drawn[1]!, tile, 2), tile * 2 + 2, drawn[2]!, tile, 2)
  }
  const tail = level > 0 ? [t(' level ', MUTED), t(String(level), GREEN, { isBold: true })] : [t(String(added), GREEN, { isBold: true }), t(' added', MUTED)]
  const long: Row = [t(String(before), TEXT, { isBold: true }), t(' → ', MUTED), t(String(after), GOLD, { isBold: true }), t(' words', MUTED), t(' · ', HAIR), ...tail]
  if (rowWidth(long) <= width) return [long]
  const mark = level > 0 ? ' L' : ' +'
  return [[t(String(before), TEXT, { isBold: true }), t('→', MUTED), t(String(after), GOLD, { isBold: true }), t(mark, MUTED), t(String(level > 0 ? level : added), GREEN, { isBold: true })]]
}

/** "Read PROJ-123 from the tracker: summary", from the ticket text the model got; '' when none was read. */
export function ticketLine(ticket: string): string {
  const key = /^TICKET (\S+)/.exec(ticket)?.[1] ?? ''
  if (key === '') return ''
  const summary = /^- Resumo: (.+)$/m.exec(ticket)?.[1] ?? ''
  return `Read ${key} from the tracker${summary ? `: ${summary}` : ''}`
}

function review(flow: Flow, width: number): Row[] {
  const rows: Row[] = [...numbers(countWords(flow.original), countWords(flow.upgraded), flow.added.length, width, flow.level), []]
  const leave = flow.isFromHistory ? button('history', 'Back', 'quiet') : button('cancel', 'Cancel', 'quiet')
  // The buttons stay above the cards, so a long rewrite never pushes them off screen.
  rows.push(...pack([button('run', 'Run it', 'gold'), button('edit', 'Edit', 'slate'), button('copy', 'Copy', 'slate'), leave], width))
  if (flow.note !== '') rows.push([t(fit(flow.note, width), flow.note.startsWith('Copied') ? GREEN : AMBER)])
  if (flow.savedTo !== '') rows.push(...wrap(`Also saved to ${flow.savedTo}`, width).map(line => [t(line, GREEN)]))
  const read = ticketLine(flow.ticket ?? '')
  if (read !== '') rows.push(...wrap(read, width).map(line => [t(line, MUTED)]))
  if (flow.interpretation !== '') rows.push([], heading('READING', width), ...paragraph(flow.interpretation, width, TEXT))
  rows.push([], heading(flow.level > 0 ? `EXECUTION · LEVEL ${flow.level}` : 'WHAT I ADDED', width))
  if (flow.added.length === 0) rows.push([t(fit('Nothing new was needed.', width), MUTED)])
  for (const item of flow.added) {
    wrap(item, Math.max(1, width - 2)).forEach((line, at) => rows.push([t(at === 0 ? '+ ' : '  ', GREEN), t(line, TEXT)]))
  }
  rows.push([])
  // A level 2 or 3 prompt is a document: it gets the whole width, the rough prompt under it.
  if (flow.level >= 2) {
    rows.push(...card('PROMPT', plain(flow.upgraded, width, 1200), width, GOLD, GOLD), ...card('YOUR PROMPT', plain(flow.original, width, 14), width, HAIR))
  } else if (width >= SIDE_BY_SIDE) {
    const left = Math.floor((width - 2) / 2)
    const right = width - 2 - left
    rows.push(...beside(card('YOUR PROMPT', plain(flow.original, left), left, HAIR), left, card('UPGRADE', plain(flow.upgraded, right), right, GOLD, GOLD), right, 2))
  } else {
    rows.push(...card('YOUR PROMPT', plain(flow.original, width), width, HAIR), ...card('UPGRADE', plain(flow.upgraded, width), width, GOLD, GOLD))
  }
  return rows
}

function failure(flow: Flow, width: number): Row[] {
  const inner = Math.max(1, width - 4)
  const lines: Line[] = [
    ...wrap('Your prompt is safe. Nothing was sent.', inner).map(text => ({ text, color: GREEN })),
    ...wrap(flow.failure, inner).map(text => ({ text, color: AMBER })),
    ...wrap('Try again, send your original as it is, or cancel to get it back in the prompt box.', inner).map(text => ({ text, color: MUTED })),
  ]
  return [
    ...card('COULD NOT FINISH', lines, width, AMBER, AMBER),
    [],
    ...pack([button('retry', 'Try again', 'gold'), button('send-original', 'Send my original', 'slate'), button('cancel', 'Cancel', 'quiet')], width),
    [],
    ...card('YOUR PROMPT', plain(flow.original, width, 14), width, HAIR),
  ]
}

function past(history: readonly Upgrade[], width: number): Row[] {
  const rows: Row[] = [heading('LAST UPGRADES', width), []]
  if (history.length === 0) rows.push(...paragraph('No upgrades yet. Type /better and a rough prompt.', width, MUTED))
  history.forEach((one, at) => {
    const note = `  ${countWords(one.original)} → ${countWords(one.upgraded)} words`
    const number = `${String(at + 1).padStart(2, '0')}  `
    const first = one.original.split('\n')[0] ?? ''
    const isNoted = width >= widthOf(number) + 12 + widthOf(note)
    const label = number + fit(first, Math.max(1, width - widthOf(number) - (isNoted ? widthOf(note) : 0)))
    rows.push([button(`hist:${at}`, label, 'row', isNoted ? note : undefined)])
  })
  rows.push([], ...pack([button('close', 'Close', 'quiet')], width))
  return rows
}

/** What the pane says while the prompt is written: a level 3 document takes minutes, and says so. */
export function writing(level: number): string {
  if (level >= 3) return 'Writing a level 3 engineering spec (agents, models, review, tests). This can take a few minutes.'
  if (level === 2) return 'Writing a level 2 prompt: plan, implementation, independent review and tests.'
  if (level === 1) return 'Writing a level 1 prompt: direct and short, no agents.'
  return 'Writing the prompt from what you asked for and what you answered.'
}

/** Every row the pane shows for a flow, at a body width in columns. */
export function view(given: Flow, history: readonly Upgrade[], columns: number): Row[] {
  // A flow kept from 0.1 (a reload across the update) lacks the newer fields.
  const flow: Flow = { ...given, interpretation: given.interpretation ?? '', level: given.level ?? 0, savedTo: given.savedTo ?? '' }
  const width = Math.max(20, Math.floor(columns))
  const rows = header(width)
  if (currentStep(flow) >= 0) rows.push(tracker(flow, width), [])
  switch (flow.step) {
    case 'reading':
      return [...rows, ...reading(flow, width, 'Reading your prompt and the environment: the level, the risks and only the questions that matter.')]
    case 'questions':
      return [...rows, ...questions(flow, width)]
    case 'rewriting':
      return [...rows, ...reading(flow, width, writing(flow.level))]
    case 'review':
      return [...rows, ...review(flow, width)]
    case 'error':
      return [...rows, ...failure(flow, width)]
    case 'history':
      return [...rows, ...past(history, width)]
    case 'compose':
      return [
        ...rows,
        heading('YOUR PROMPT', width),
        [{ kind: 'input', key: 'compose', placeholder: 'Type a rough prompt', submit: 'upgrade' }],
        [],
        ...paragraph('Enter upgrades it. Nothing is sent until you press Run it.', width, MUTED),
        [],
        ...pack([button('close', 'Cancel', 'quiet')], width),
      ]
    default:
      return [...rows, ...paragraph('Nothing in progress. Type /better and a rough prompt.', width, MUTED), [], ...pack([button('close', 'Close', 'quiet')], width)]
  }
}
