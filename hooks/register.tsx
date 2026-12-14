// Prompt Upgrade: turns a rough prompt into a clear one in a pane, and sends nothing until Run it is pressed.
import { atom, read, update } from 'claude-code'
import type { ButtonProps, EngineInterface, Register, RenderSurface, TextProps, UiOpenResult } from 'claude-code'

import type { Answer, Flow, Question, Upgrade } from '../types'
import {
  applyScope,
  classify,
  describeEnvironment,
  explain,
  parseAnalysis,
  parseRewrite,
  pickModel,
  planName,
  questionRequest,
  readCloudId,
  readGitStatus,
  readHistory,
  readNestedRepos,
  readTicket,
  remember,
  rewriteRequest,
  ticketIn,
  withScopeQuestion,
  withTestQuestion,
} from './logic'
import { GOLD, HAIR, INK, MUTED, TEXT, view } from './view'
import type { ButtonSeg, Row, TextSeg } from './view'

const PANE = 'prompt-upgrade'
const PANE_ARGS = { id: PANE, title: 'Prompt Upgrade', focus: true, closeOnEscape: true, rows: 26 } as const

const IDLE: Flow = {
  step: 'idle',
  runId: 0,
  original: '',
  questions: [],
  answers: [],
  otherAt: -1,
  upgraded: '',
  added: [],
  failedAt: '',
  failure: '',
  note: '',
  isFromHistory: false,
  analysis: null,
  env: '',
  ticket: '',
  interpretation: '',
  level: 0,
  savedTo: '',
}
const OPEN: Answer = { state: 'open', text: '' }
const SKIPPED: Answer = { state: 'skipped', text: '' }

const flow = atom({ plugin: 'prompt-upgrade', key: 'flow' } as const, IDLE)
const isAuto = atom({ plugin: 'prompt-upgrade', key: 'isAuto' } as const, false)
const history = atom({ plugin: 'prompt-upgrade', key: 'history' } as const, [])
const isEditPassing = atom({ plugin: 'prompt-upgrade', key: 'isEditPassing' } as const, false)

type Engine = EngineInterface

// `auto` picks the model by step and level (pickModel); any other value forces that model on both calls.
let modelOption = 'auto'
// The store is read once per load of the module; the session's state is what every hook reads after.
let isHydrated = false

async function hydrate($: Engine) {
  if (isHydrated) return
  isHydrated = true
  try {
    const [auto, kept] = await Promise.all([$.store.get('isAuto'), $.store.get('history')])
    await update($, isAuto, () => auto === true)
    await update($, history, () => readHistory(kept))
  } catch {
    isHydrated = false
  }
}

// A new flow: everything of the last one gone, its run id moved on so a model call still in flight is ignored.
const fresh = (last: Flow, more: Partial<Flow> = {}): Flow => ({ ...IDLE, runId: last.runId + 1, ...more })

// Applies a change to the flow where it still holds, and says what was written (null where it was declined).
async function move($: Engine, change: (now: Flow) => Flow | null): Promise<Flow | null> {
  const out: { written: Flow | null } = { written: null }
  await update($, flow, now => {
    out.written = change(now)
    return out.written ?? now
  })
  return out.written
}

const isLive = (one: Flow) => !one.isFromHistory && one.original !== '' && ['reading', 'questions', 'rewriting', 'review', 'error'].includes(one.step)

// Puts a text back in the prompt box, after a draft already there; the clipboard where no box takes it.
async function giveBack($: Engine, text: string): Promise<boolean> {
  if (text.trim() === '') return true
  const box = await $.prompt.read().catch(() => ({ text: '', cursor: 0 }))
  if (box.text.trim() === text.trim()) return true
  const filled = await $.prompt.fill(box.text.trim() === '' ? { text } : { text: `\n${text}`, mode: 'append' }).catch(() => ({ isFilled: false }))
  if (filled.isFilled) return true
  await $.ui.copy({ text }).catch(() => undefined)
  $.ui.toast('Prompt Upgrade: the prompt box could not take your prompt, so it is on the clipboard.')
  return false
}

// Waits for the pane to be seated. On a window too narrow for it, the words go back to the prompt box.
async function seat($: Engine, opening: Promise<UiOpenResult>, original: string): Promise<boolean> {
  const opened = await opening.catch(() => null)
  if (opened?.isPlaced) return true
  await move($, now => fresh(now))
  await $.ui.close({ id: PANE }).catch(() => undefined)
  await giveBack($, original)
  $.ui.toast(`Prompt Upgrade: the window is too narrow for the pane${original === '' ? '.' : ', so your prompt is back in the prompt box.'}`)
  return false
}

async function fail($: Engine, id: number, failedAt: Flow['failedAt'], failure: string) {
  await move($, now => (now.runId === id ? { ...now, step: 'error', failedAt, failure, otherAt: -1 } : null))
}

async function keep($: Engine, upgrade: Upgrade) {
  const list = await update($, history, now => remember(now, upgrade))
  await $.store.set('history', list).catch(() => undefined)
}

// A model call a press or a reload starts runs on after it: the press answers at once and the pane shows the step.
const later = (work: Promise<unknown>) => void work.catch(() => undefined)

const MEMORY_NAMES = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md']
const FILE_CAP = 20_000
const ALL_CAP = 60_000
const CLI_PROBE = 'PATH="$PATH:$HOME/.local/bin:$HOME/.grok/bin"; for c in grok codex gemini gh glab; do command -v "$c" >/dev/null 2>&1 && echo "$c"; done'

// Agent Teams is experimental and off unless this variable is 1; the level 3 prompt depends on it.
const TEAMS_PROBE = 'printenv CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS'

// A workspace of many projects keeps one .git per project folder; the root's own git then says nothing of the task.
const NESTED_PROBE = "find . -mindepth 2 -maxdepth 2 -name .git -printf '%h\\n' 2>/dev/null"

const unique = (items: readonly string[]) => [...new Set(items.filter(one => one.trim() !== ''))]

// What the session has: the working folder, git, CLIs, agents, MCP servers and skills, read now. Whatever
// cannot be read is left out: the model is told the list is the only one it may name.
async function gather($: Engine): Promise<string> {
  const cwd = await $.session.cwd().catch(() => '')
  const [git, nested, clis, teams, usage] = await Promise.all([
    $.process.run(['git', 'status', '--porcelain', '--branch'], { timeoutMs: 8_000 }).catch(() => null),
    $.process.run(['sh', '-c', NESTED_PROBE], { timeoutMs: 8_000 }).catch(() => null),
    $.process.run(['sh', '-c', CLI_PROBE], { timeoutMs: 8_000 }).catch(() => null),
    $.process.run(['sh', '-c', TEAMS_PROBE], { timeoutMs: 8_000 }).catch(() => null),
    $.session.usage({ breakdown: 'summary' }).catch(() => null),
  ])
  const breakdown = usage?.context.breakdown
  const isRepo = git !== null && git.exitCode === 0
  const status = isRepo ? readGitStatus(git.stdout) : { branch: '', changed: 0 }
  return describeEnvironment({
    cwd,
    ...status,
    isRepo,
    repos: nested && nested.exitCode === 0 ? readNestedRepos(nested.stdout) : [],
    clis: clis ? unique(clis.stdout.split('\n').map(one => one.trim())) : [],
    agents: unique((breakdown?.agents ?? []).map(one => one.agentType)),
    mcpServers: unique((breakdown?.mcpTools ?? []).map(one => one.serverName)),
    skills: unique((breakdown?.skills?.skillFrontmatter ?? []).map(one => one.name)),
    agentTeams: teams !== null && teams.exitCode === 0 && teams.stdout.trim() === '1',
  })
}

type ToolText = { content: Array<{ type: string; text?: string }>; isError: boolean } | null
const textOf = (result: ToolText) => (result && !result.isError ? result.content.map(block => (block.type === 'text' ? (block.text ?? '') : '')).join('') : '')

// The ticket the request names, read through a connected MCP server that offers getJiraIssue, with the session's
// own connection. '' when there is none, the call fails or the answer cannot be read: the scope question covers it.
async function fetchTicket($: Engine, key: string): Promise<string> {
  if (key === '') return ''
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => null)
  const tool = (usage?.context.breakdown?.mcpTools ?? []).find(one => one.name.endsWith('__getJiraIssue'))
  if (!tool) return ''
  const sites = textOf(await $.mcp.call(tool.serverName, 'getAccessibleAtlassianResources', {}).catch(() => null))
  const cloudId = readCloudId(sites)
  if (cloudId === '') return ''
  const args = { cloudId, issueIdOrKey: key, view: 'evidence', responseContentFormat: 'markdown' }
  return readTicket(textOf(await $.mcp.call(tool.serverName, 'getJiraIssue', args).catch(() => null)))
}

// The project's instructions the executing session will load (CLAUDE.md, AGENTS.md), so the prompt never
// contradicts them. The session's own memory files when it lists them, else the working folder's CLAUDE.md.
async function instructions($: Engine): Promise<string> {
  const usage = await $.session.usage({ breakdown: 'summary' }).catch(() => null)
  let paths = unique((usage?.context.breakdown?.memoryFiles ?? []).map(one => one.path)).filter(path => MEMORY_NAMES.some(name => path.endsWith(`/${name}`)))
  if (paths.length === 0) {
    const own = `${await $.session.cwd().catch(() => '.')}/CLAUDE.md`
    if (await $.fs.exists(own).catch(() => false)) paths = [own]
  }
  const parts: string[] = []
  let room = ALL_CAP
  for (const path of paths) {
    if (room <= 0) break
    const text = await $.fs.read(path).catch(() => '')
    if (text.trim() === '') continue
    const cut = text.slice(0, Math.min(FILE_CAP, room))
    room -= cut.length
    parts.push(`### ${path}\n${cut}${cut.length < text.length ? '\n[... cortado]' : ''}`)
  }
  if (parts.length === 0) return ''
  return `INSTRUÇÕES DO PROJETO (carregadas pela sessão que vai executar; o prompt não pode contradizê-las):\n\n${parts.join('\n\n')}`
}

// A level 3 prompt is also written to plans/, under the ticket (or the id), never over a file already there.
async function save($: Engine, started: Flow, prompt: string): Promise<string> {
  const cwd = await $.session.cwd()
  const base = `${cwd}/plans/${planName(started.analysis, started.original)}`
  for (let n = 1; n <= 9; n++) {
    const path = n === 1 ? `${base}.md` : `${base}-${n}.md`
    if (await $.fs.exists(path)) continue
    await $.fs.write(path, `${prompt}\n`)
    return path
  }
  return ''
}

// Step 3: asks for the engineering prompt. `from` is the run the caller saw; a flow that moved on since is left alone.
async function rewrite($: Engine, from: number) {
  const started = await move($, now => {
    if (now.runId !== from || now.original === '') return null
    const answers = now.answers.map(one => (one.state === 'open' ? SKIPPED : one))
    // The scope question's answer sets the level the prompt is written at, and the model it is written with.
    const analysis = applyScope(now.analysis, now.questions, answers)
    return { ...now, step: 'rewriting', runId: now.runId + 1, otherAt: -1, note: '', answers, analysis, level: analysis?.level ?? now.level }
  })
  if (!started) return
  const id = started.runId
  try {
    const context = { analysis: started.analysis, env: started.env, instructions: await instructions($), ticket: started.ticket ?? '' }
    const pick = pickModel('generation', started.level, modelOption)
    const reply = await $.model.complete({ ...pick, ...rewriteRequest(started.original, started.questions, started.answers, context), timeoutMs: 600_000 })
    if (!reply.isAnswered) return await fail($, id, 'rewrite', explain(reply))
    const parsed = parseRewrite(reply.text)
    if (!parsed) return await fail($, id, 'rewrite', 'The model answered, but not with a prompt.')
    const level = parsed.level ?? started.level
    const savedTo = level >= 3 ? await save($, started, parsed.prompt).catch(() => '') : ''
    const interpretation = parsed.interpretation ?? started.analysis?.interpretation ?? ''
    const shown = await move($, now =>
      now.runId === id ? { ...now, step: 'review', upgraded: parsed.prompt, added: parsed.added, interpretation, level, savedTo } : null,
    )
    const kept: Upgrade = { at: await $.clock.now(), original: started.original, upgraded: parsed.prompt, added: parsed.added }
    if (level > 0) kept.level = level
    if (shown) await keep($, kept)
  } catch {
    await fail($, id, 'rewrite', 'The model could not be reached.')
  }
}

// Step 1 into step 2: reads the environment, analyses the request and asks only what is essential.
// None worth asking goes straight to the rewrite.
async function ask($: Engine, id: number) {
  const now = await read($, flow)
  if (now.runId !== id || now.step !== 'reading') return
  let questions: Question[]
  let analysis: Flow['analysis']
  const [env, ticket] = await Promise.all([
    now.env !== '' ? now.env : gather($).catch(() => ''),
    now.ticket ? now.ticket : fetchTicket($, ticketIn(now.original)).catch(() => ''),
  ])
  try {
    const pick = pickModel('analysis', 0, modelOption)
    const reply = await $.model.complete({ ...pick, ...questionRequest(now.original, env, ticket), timeoutMs: 120_000 })
    if (!reply.isAnswered) return await fail($, id, 'questions', explain(reply))
    const parsed = parseAnalysis(reply.text, now.original)
    analysis = parsed.analysis
    questions = withTestQuestion(withScopeQuestion(parsed.questions, analysis, now.original, ticket !== ''), analysis)
  } catch {
    return await fail($, id, 'questions', 'The model could not be reached.')
  }
  const known = await move($, one => (one.runId === id ? { ...one, env, ticket, analysis, level: analysis?.level ?? 0 } : null))
  if (!known) return
  if (questions.length === 0) return await rewrite($, id)
  await move($, one => (one.runId === id ? { ...one, step: 'questions', questions, answers: questions.map(() => OPEN) } : null))
}

// Starts an upgrade: the pane opens while the caller's dispatch is still running (so it is the person's ask and
// is seated at any width), and the model is asked in the background.
async function begin($: Engine, text: string) {
  const started = await move($, now => fresh(now, { step: 'reading', original: text.trim() }))
  await update($, isEditPassing, () => false)
  if (!started) return
  const opening = $.ui.open(PANE_ARGS)
  later((async () => {
    if (await seat($, opening, started.original)) await ask($, started.runId)
  })())
}

async function show($: Engine, more: Partial<Flow>) {
  await move($, now => fresh(now, more))
  const opening = $.ui.open(PANE_ARGS)
  later(seat($, opening, ''))
}

async function settle($: Engine, at: number, answer: Answer) {
  const next = await move($, now =>
    now.step === 'questions' && now.answers[at] ? { ...now, otherAt: -1, answers: now.answers.map((one, index) => (index === at ? answer : one)) } : null,
  )
  if (next && next.answers.every(one => one.state !== 'open')) later(rewrite($, next.runId))
}

async function leave($: Engine): Promise<Flow> {
  const before = await read($, flow)
  await move($, now => fresh(now))
  return before
}

// Cancel: the pane closes and the original prompt is back in the prompt box, so nothing is lost.
async function cancel($: Engine) {
  const before = await leave($)
  await $.ui.close({ id: PANE }).catch(() => undefined)
  if (isLive(before)) await giveBack($, before.original)
}

// Run it, or Send my original: the one place a prompt is sent. It leaves as a plugin's prompt, which
// `classify` never intercepts, so it cannot come back into the pane.
async function send($: Engine, pick: (one: Flow) => string) {
  const before = await read($, flow)
  const text = pick(before).trim()
  if (text === '') return
  await move($, now => fresh(now))
  await $.ui.close({ id: PANE }).catch(() => undefined)
  // Should the engine have left the dropped prompt in the box, it is taken out before the upgrade is sent.
  const box = await $.prompt.read().catch(() => ({ text: '', cursor: 0 }))
  if (box.text.trim() !== '' && box.text.trim() === before.original.trim()) await $.prompt.fill({ text: '' }).catch(() => undefined)
  const sent = await $.prompt.submit({ text, asUser: true }).catch(() => null)
  if (sent && sent.drop === undefined) return
  await giveBack($, text)
  $.ui.toast('Prompt Upgrade: the prompt was not accepted, so it is back in the prompt box.')
}

// Edit: the upgraded text goes to the prompt box, where it is changed freely and Enter runs it untouched.
async function edit($: Engine) {
  const before = await read($, flow)
  if (before.step !== 'review' || before.upgraded === '') return
  await move($, now => fresh(now))
  await $.ui.close({ id: PANE }).catch(() => undefined)
  await update($, isEditPassing, () => true)
  if (!(await giveBack($, before.upgraded))) await update($, isEditPassing, () => false)
}

async function copy($: Engine, surface: RenderSurface | undefined) {
  const { upgraded } = await read($, flow)
  const done = await $.ui.copy(surface ? { text: upgraded, surface } : { text: upgraded }).catch(() => null)
  const note = done?.isCopied ? 'Copied to the clipboard.' : 'The clipboard could not be reached from here.'
  await move($, now => (now.step === 'review' ? { ...now, note } : null))
}

async function retry($: Engine) {
  const now = await read($, flow)
  if (now.step !== 'error') return
  if (now.failedAt === 'rewrite') return later(rewrite($, now.runId))
  const again = await move($, one => (one.runId === now.runId ? { ...one, step: 'reading', runId: one.runId + 1, failedAt: '', failure: '' } : null))
  if (again) later(ask($, again.runId))
}

// Every press and every field of the pane, by the key the view gave it. State changes only from here,
// the command and the prompt hook: never from a draw.
async function act($: Engine, key: string, surface: RenderSurface | undefined, value = '') {
  const [name, first, second] = key.split(':')
  const at = Number(first)
  try {
    switch (name) {
      case 'cancel':
        return await cancel($)
      case 'close':
        await leave($)
        return await $.ui.close({ id: PANE }).catch(() => undefined)
      case 'run':
        return await send($, one => (one.step === 'review' ? one.upgraded : ''))
      case 'send-original':
        return await send($, one => (one.step === 'error' ? one.original : ''))
      case 'edit':
        return await edit($)
      case 'copy':
        return await copy($, surface)
      case 'retry':
        return await retry($)
      case 'upgrade-now': {
        const now = await read($, flow)
        return now.step === 'questions' ? later(rewrite($, now.runId)) : undefined
      }
      case 'opt': {
        const now = await read($, flow)
        const text = now.questions[at]?.options[Number(second)]
        return text === undefined ? undefined : await settle($, at, { state: 'answered', text })
      }
      case 'other':
        await move($, now => (now.step === 'questions' && now.answers[at] ? { ...now, otherAt: at } : null))
        return
      case 'typed':
        if (value.trim() === '') {
          await move($, now => (now.step === 'questions' ? { ...now, otherAt: -1 } : null))
          return
        }
        return await settle($, at, { state: 'answered', text: value.trim() })
      case 'skip':
        return await settle($, at, SKIPPED)
      case 'reopen':
        return await settle($, at, OPEN)
      case 'history':
        await move($, now => fresh(now, { step: 'history' }))
        return
      case 'hist': {
        const one = (await read($, history))[at]
        if (one) await move($, now => fresh(now, { step: 'review', original: one.original, upgraded: one.upgraded, added: one.added, level: one.level ?? 0, isFromHistory: true }))
        return
      }
      case 'compose':
        if (value.trim() !== '') await begin($, value)
        return
    }
  } catch (error) {
    $.ui.log(`prompt-upgrade: ${key} failed (${error instanceof Error ? error.message : String(error)})`, { to: 'debug' })
  }
}

// After a reload the module's own work is gone while the flow stays: a model call that was in flight is asked again.
async function resume($: Engine) {
  const now = await read($, flow)
  if (now.step === 'idle') return
  const panes = await $.ui.panes().catch(() => [])
  if (!panes.some(pane => pane.id === PANE)) void $.ui.open(PANE_ARGS).catch(() => undefined)
  if (now.step === 'rewriting') return rewrite($, now.runId)
  if (now.step !== 'reading') return
  const again = await move($, one => (one.runId === now.runId ? { ...one, runId: one.runId + 1 } : null))
  if (again) await ask($, again.runId)
}

// A command that throws would show nothing: say what failed instead.
async function safely(run: () => Promise<{ text: string }>): Promise<{ text: string }> {
  try {
    return await run()
  } catch (error) {
    return { text: `Prompt Upgrade could not do that (${error instanceof Error ? error.message : String(error)}). Nothing was sent.` }
  }
}

const paint = (seg: TextSeg): TextProps => {
  const props: TextProps = { color: seg.color, wrap: 'truncate-end' }
  if (seg.bg !== undefined) props.backgroundColor = seg.bg
  if (seg.isBold) props.bold = true
  return props
}

const CHIPS: Record<ButtonSeg['look'], TextProps> = {
  gold: { backgroundColor: GOLD, color: INK, bold: true },
  slate: { backgroundColor: HAIR, color: TEXT },
  quiet: { color: MUTED },
  row: { color: TEXT },
}

export const register: Register = (on, options) => {
  if (typeof options.model === 'string' && options.model.trim() !== '') modelOption = options.model.trim()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'better',
      description: 'Turn a rough request into an engineering prompt (level 1 to 3) in a pane before it is sent',
      argumentHint: '[your rough prompt | on | off | history]',
    }).catch(() => undefined)
    await hydrate($)
    later(resume($))

    return next(e)
  })

  on('command.run', { command: 'better' }, ($, e) => safely(async () => {
    await hydrate($)
    const args = e.args.trim()
    const word = args.toLowerCase()

    if (word === 'on' || word === 'off') {
      const isOn = word === 'on'
      await update($, isAuto, () => isOn)
      await $.store.set('isAuto', isOn)
      return {
        text: isOn
          ? 'Prompt Upgrade: automatic mode is on. A prompt you type opens in the pane first. Start it with > to send it as it is.'
          : 'Prompt Upgrade: automatic mode is off. /better <your prompt> upgrades one.',
      }
    }
    if (word === 'history') {
      const count = (await read($, history)).length
      if (count === 0) return { text: 'Prompt Upgrade: no upgrades yet. /better <your prompt> makes the first.' }
      await show($, { step: 'history' })
      return { text: `Prompt Upgrade: your last ${count === 1 ? 'upgrade is' : `${count} upgrades are`} in the pane.` }
    }
    if (args === '') {
      await show($, { step: 'compose' })
      return { text: 'Prompt Upgrade: type your rough prompt in the pane.' }
    }
    await begin($, args)
    return { text: 'Prompt Upgrade: upgrading your prompt in the pane. Nothing is sent until you press Run it.' }
  }))

  // Automatic mode: a prompt typed in the prompt box goes to the pane instead of being sent.
  on('prompt.submit', async ($, e, next) => {
    if (e.origin.kind !== 'composer') return next(e)
    await hydrate($)
    const isCommand = e.text.trimStart().startsWith('/')
    if (!isCommand && (await read($, isEditPassing))) {
      await update($, isEditPassing, () => false)
      return next(e)
    }
    const sent = { text: e.text, originKind: e.origin.kind, hasAttachments: (e.attachments?.length ?? 0) > 0, isMidTurn: e.turnId !== undefined }
    const verdict = classify(sent, await read($, isAuto))
    if (verdict.kind === 'pass') return next(e)
    if (verdict.kind === 'strip') return next({ ...e, text: verdict.text })
    await begin($, verdict.text)

    return { drop: 'Prompt Upgrade is reading your prompt. Nothing is sent until you press Run it.' }
  }).catch(($, e, next) => next(e)) // whatever fails here, the prompt goes through as typed

  // The person's own close (Esc, the close mark) is a Cancel: the prompt goes back to the prompt box.
  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    if (e.origin.kind !== 'person') return closed
    const before = await leave($)
    if (isLive(before)) await giveBack($, before.original)

    return closed
  }).catch(($, e, next) => next(e)) // a failure here never keeps the pane open

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const table = $.ui.resolve(e)
    const { Box, Text, Button } = table
    const Field = 'Input' in table ? table.Input : null
    const now = await read($, flow)
    const list = now.step === 'history' ? await read($, history) : []
    const rows = view(now, list, e.props.bodyColumns)
    // The gold chip is the screen's main action: the focus starts on it, so Enter presses it.
    let isMainTaken = false

    const chip = (seg: ButtonSeg) => {
      const props: ButtonProps = { key: seg.key, plain: true, onPress: press => act($, seg.key, press.surface) }
      if (seg.look === 'gold' && !isMainTaken) {
        props.autoFocus = true
        isMainTaken = true
      }
      const isChip = seg.look === 'gold' || seg.look === 'slate'
      const label = <Text {...CHIPS[seg.look]}>{isChip ? ` ${seg.label} ` : seg.label}</Text>
      if (seg.note === undefined) return <Button {...props}>{label}</Button>
      return (
        <Button {...props}>
          {label}
          <Text color={MUTED}>{seg.note}</Text>
        </Button>
      )
    }

    const line = (row: Row) => {
      if (row.length === 0) return <Text> </Text>
      return (
        <Box flexDirection="row">
          {row.map(seg => {
            if (seg.kind === 'text') return <Text {...paint(seg)}>{seg.text}</Text>
            if (seg.kind === 'button') return chip(seg)
            if (Field === null) return <Text color={MUTED}>Typing is not available on this screen.</Text>
            return <Field key={seg.key} placeholder={seg.placeholder} submitLabel={seg.submit} autoFocus onSubmit={(value, input) => act($, seg.key, input.surface, value)} />
          })}
        </Box>
      )
    }

    return <Box flexDirection="column">{rows.map(line)}</Box>
  })
}
