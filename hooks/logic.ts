// The rules of Prompt Upgrade with nothing of the engine in them: which prompts are intercepted,
// what the model is asked, and how its answers are read.
import type { Analysis, Answer, Question, Upgrade } from '../types'
import { ANALYSIS_RULES, GENERATOR_RULES, TEST_QUESTION } from './rules'

export const HISTORY_LIMIT = 20

/** A prompt as it reaches `prompt.submit`, reduced to what the rules read. */
export type Submission = {
  text: string
  /** `e.origin.kind`: only the person's own Enter (`composer`) is ever intercepted. */
  originKind: string
  hasAttachments: boolean
  /** A turn was running when it was sent. */
  isMidTurn: boolean
}

export type Verdict = { kind: 'pass' } | { kind: 'strip'; text: string } | { kind: 'intercept'; text: string }

const ACKNOWLEDGEMENT =
  /^(y|yes|yep|yeah|no|nope|ok|okay|sure|go|go ahead|go on|keep going|continue|proceed|do it|carry on|thanks|thank you|stop|wait|sim|s|não|nao|n|pode|pode seguir|pode continuar|continua|continuar|segue|isso|beleza|obrigado|obrigada|valeu|perfeito)\b/i
const FILE_MENTION = /(^|\s)@[\w.~/-]+/

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

/** "yes", "keep going", "ok, pode seguir": a reply to Claude, not a prompt worth upgrading. */
export function isShortReply(text: string): boolean {
  const reply = text.trim()
  if (reply.includes('\n')) return false
  const words = countWords(reply)
  return words <= 3 || reply.length <= 15 || (words <= 6 && ACKNOWLEDGEMENT.test(reply))
}

/**
 * Decides what happens to a submitted prompt. A prompt the mod itself sent has a plugin origin,
 * so it passes whatever the mode: the upgraded prompt can never come back into the pane.
 */
export function classify(sent: Submission, isAuto: boolean): Verdict {
  if (sent.originKind !== 'composer' || !isAuto) return { kind: 'pass' }
  if (sent.hasAttachments || sent.isMidTurn) return { kind: 'pass' }
  const text = sent.text.trim()
  if (text === '' || text.startsWith('/') || text.startsWith('!')) return { kind: 'pass' }
  if (text.startsWith('>')) return { kind: 'strip', text: text.slice(1).trimStart() }
  if (FILE_MENTION.test(text) || isShortReply(text)) return { kind: 'pass' }
  return { kind: 'intercept', text }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function clean(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(/\s+/g, ' ').trim()
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text
}

// The first JSON object or array in a reply, code fences and chatter around it ignored.
function jsonIn(text: string): unknown {
  const body = text.replace(/```[a-z]*/gi, '')
  const starts = [body.indexOf('{'), body.indexOf('[')].filter(at => at >= 0)
  if (starts.length === 0) return undefined
  const start = Math.min(...starts)
  const end = body.lastIndexOf(body[start] === '{' ? '}' : ']')
  if (end <= start) return undefined
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    return undefined
  }
}

const OWN_CHIPS = /^(other|skip|outro|outra|pular)\b/i

/** Reads the model's questions: at most three, each with two to four distinct options. Anything else is dropped. */
export function parseQuestions(reply: string): Question[] {
  const data = jsonIn(reply)
  const list: unknown[] = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.questions) ? data.questions : []
  const questions: Question[] = []
  for (const item of list) {
    if (!isRecord(item)) continue
    const text = clean(item.question ?? item.q ?? item.text, 160)
    const raw: unknown[] = Array.isArray(item.options) ? item.options : Array.isArray(item.choices) ? item.choices : []
    const options: string[] = []
    for (const one of raw) {
      const label = clean(one, 48)
      const isTaken = options.some(option => option.toLowerCase() === label.toLowerCase())
      if (label === '' || isTaken || OWN_CHIPS.test(label)) continue
      options.push(label)
      if (options.length === 4) break
    }
    if (text !== '' && options.length >= 2) questions.push({ text, options })
    if (questions.length === 3) break
  }
  return questions
}

function bullets(block: string): string[] {
  return block
    .split('\n')
    .map(line => clean(line.replace(/^\s*(?:[-*•+]|\d+[.)])\s*/, ''), 120))
    .filter(line => line !== '')
    .slice(0, 8)
}

export type Rewrite = { prompt: string; added: string[]; interpretation?: string; level?: number }

const tag = (reply: string, name: string): string | undefined => new RegExp(`<${name}>([\\s\\S]*?)(?:</${name}>|$)`, 'i').exec(reply)?.[1]

/**
 * Reads the model's answer: the prompt and, beside it, the reading of the request, the level and the
 * execution plan (shown as the added lines). The 0.1 shape, a prompt and its added lines, still reads.
 * Null when it holds no prompt.
 */
export function parseRewrite(reply: string): Rewrite | null {
  // The prompt runs to its own closing tag, the last one: a prompt may quote tags of its own.
  const open = reply.search(/<prompt>/i)
  if (open >= 0) {
    const close = reply.toLowerCase().lastIndexOf('</prompt>')
    const prompt = reply.slice(open + '<prompt>'.length, close > open ? close : undefined).trim()
    if (prompt === '') return null
    const head = reply.slice(0, open)
    const plan = tag(head, 'arquitetura') ?? tag(reply, 'added') ?? ''
    const out: Rewrite = { prompt, added: bullets(plan) }
    const reading = clean(tag(head, 'interpretacao') ?? '', 700)
    if (reading !== '') out.interpretation = reading
    const level = Number(/^\s*([123])\b/.exec(tag(head, 'nivel') ?? '')?.[1])
    if (level >= 1) out.level = level
    return out
  }
  const data = jsonIn(reply)
  if (isRecord(data) && typeof data.prompt === 'string' && data.prompt.trim() !== '') {
    const added = Array.isArray(data.added) ? data.added.map(one => clean(one, 120)).filter(one => one !== '') : []
    return { prompt: data.prompt.trim(), added: added.slice(0, 8) }
  }
  const prompt = reply.replace(/```[a-z]*/gi, '').trim()
  return prompt === '' ? null : { prompt, added: [] }
}

export type ModelAsk = { system: string; prompt: string }

const TICKET = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/

const strings = (value: unknown, max = 8): string[] =>
  Array.isArray(value) ? value.map(one => clean(one, 240)).filter(one => one !== '').slice(0, max) : []

/** A ticket key as the request itself writes it, or ''. */
export function ticketIn(text: string): string {
  return TICKET.exec(text)?.[0] ?? ''
}

/**
 * Reads the analysis: the level, what the request means and the questions. A ticket the model names
 * counts only when the request itself carries it; anything unreadable leaves the analysis null and
 * the questions as parseQuestions reads them.
 */
export function parseAnalysis(reply: string, original: string): { analysis: Analysis | null; questions: Question[] } {
  const questions = parseQuestions(reply)
  const data = jsonIn(reply)
  if (!isRecord(data)) return { analysis: null, questions }
  const level = Number(data.level)
  const named = clean(data.ticket, 24).toUpperCase()
  const ticket = named !== '' && original.toUpperCase().includes(named) && TICKET.test(named) ? named : ticketIn(original)
  const id = clean(data.id, 60)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const analysis: Analysis = {
    objective: clean(data.objective, 400),
    interpretation: clean(data.interpretation, 600),
    level: level >= 1 && level <= 3 ? Math.round(level) : 0,
    levelReason: clean(data.levelReason, 300),
    changesCode: data.changesCode === true,
    ticket,
    id: TICKET.test(id.toUpperCase()) ? '' : id,
    mechanism: clean(data.mechanism, 40),
    roles: strings(data.roles),
    implicit: strings(data.implicit),
    risks: strings(data.risks),
    assumptions: strings(data.assumptions),
  }
  return { analysis, questions }
}

/**
 * The questions shown: the model's, and, when the task changes code, the one about build and tests,
 * which the person answers for each request. Three at most, so that one takes the third place.
 */
export function withTestQuestion(questions: readonly Question[], analysis: Analysis | null): Question[] {
  if (!analysis?.changesCode) return questions.slice(0, 3)
  const own = questions.filter(one => !/\b(build|testes?|tests?|compil)/i.test(one.text)).slice(0, 2)
  return [...own, { text: TEST_QUESTION.text, options: [...TEST_QUESTION.options] }]
}

export function questionRequest(original: string, env = ''): ModelAsk {
  const ambiente = env.trim() === '' ? 'AMBIENTE: não foi possível ler.' : env
  return { system: ANALYSIS_RULES, prompt: `${ambiente}\n\nO pedido:\n<pedido>\n${original}\n</pedido>` }
}

/** What the generation reads besides the request: the analysis, the environment and the project's instructions. */
export type GenerationContext = { analysis: Analysis | null; env: string; instructions: string }

const NO_CONTEXT: GenerationContext = { analysis: null, env: '', instructions: '' }

export function rewriteRequest(original: string, questions: readonly Question[], answers: readonly Answer[], context: GenerationContext = NO_CONTEXT): ModelAsk {
  const given = questions
    .map((question, at) => ({ question, answer: answers[at] }))
    .filter(pair => pair.answer?.state === 'answered' && pair.answer.text.trim() !== '')
    .map(pair => `- ${pair.question.text} -> ${pair.answer?.text.trim()}`)
  const respostas = given.length > 0 ? `RESPOSTAS da pessoa:\n${given.join('\n')}` : 'RESPOSTAS: a pessoa não respondeu nenhuma pergunta. Não presuma o que ficou em aberto.'
  const analise = context.analysis ? `ANÁLISE:\n${JSON.stringify(context.analysis, null, 1)}` : 'ANÁLISE: indisponível. Classifique você mesmo, pelo critério do nível.'
  const ambiente = context.env.trim() === '' ? 'AMBIENTE: não foi possível ler. Mande o executor verificar cada ferramenta antes de usar.' : context.env
  const instrucoes = context.instructions.trim() === '' ? 'INSTRUÇÕES DO PROJETO: nenhuma lida.' : context.instructions
  return {
    system: GENERATOR_RULES,
    prompt: `${instrucoes}\n\n${ambiente}\n\n${analise}\n\n${respostas}\n\nO pedido:\n<pedido>\n${original}\n</pedido>`,
  }
}

/** Which model each call uses: the option when it names one, else by step and level. */
export function pickModel(step: 'analysis' | 'generation', level: number, option: string): { model: string; effort: 'medium' | 'high'; maxTokens: number } {
  const forced = option.trim() !== '' && option.trim().toLowerCase() !== 'auto' ? option.trim() : ''
  if (step === 'analysis') return { model: forced || 'sonnet', effort: 'medium', maxTokens: 3000 }
  if (level >= 3) return { model: forced || 'opus', effort: 'high', maxTokens: 32000 }
  return { model: forced || 'sonnet', effort: level === 2 ? 'high' : 'medium', maxTokens: level === 2 ? 16000 : 8000 }
}

/** What the mod could read of the session, before it is put in words for the model. */
export type Environment = {
  cwd: string
  branch: string
  changed: number
  isRepo: boolean
  /** Git repositories one folder below the working folder: a workspace of many projects. */
  repos?: string[]
  clis: string[]
  agents: string[]
  mcpServers: string[]
  skills: string[]
}

/** The environment as the model reads it: the only list of tools it may name. */
const REPOS_SHOWN = 60

/** The folders that hold their own .git, from `find . -mindepth 2 -maxdepth 2 -name .git -printf '%h\n'`. */
export function readNestedRepos(stdout: string): string[] {
  const names = stdout.split('\n').map(line => line.trim().replace(/^\.\//, '')).filter(name => name !== '' && name !== '.')
  return [...new Set(names)].sort()
}

export function describeEnvironment(env: Environment): string {
  const list = (items: readonly string[]) => (items.length === 0 ? 'nenhum encontrado' : items.join(', '))
  const own = env.isRepo ? `branch ${env.branch || '(desconhecida)'}; ${env.changed} entradas alteradas ou não rastreadas` : 'não é um repositório git'
  const repos = env.repos ?? []
  const shown = repos.slice(0, REPOS_SHOWN).join(', ') + (repos.length > REPOS_SHOWN ? ` e mais ${repos.length - REPOS_SHOWN}` : '')
  const git =
    repos.length === 0
      ? own
      : `workspace com ${repos.length} repositórios git próprios (${shown}), cada um com a sua branch. ${env.isRepo ? `O git da raiz (${own}) é do workspace, não do repositório da tarefa.` : 'A raiz não é um repositório git.'}`
  return [
    'AMBIENTE (lido agora pelo mod; é a única lista de ferramentas que o prompt pode citar como disponível):',
    `- Diretório de trabalho: ${env.cwd || '(desconhecido)'}`,
    `- Git: ${git}`,
    `- CLIs no PATH: ${list(env.clis)}`,
    `- Agents do Agent tool: ${list(env.agents)}`,
    `- Servidores MCP: ${list(env.mcpServers)}`,
    `- Skills: ${list(env.skills)}`,
  ].join('\n')
}

/** The branch and the count of changed entries, from `git status --porcelain --branch`. */
export function readGitStatus(stdout: string): { branch: string; changed: number } {
  const lines = stdout.split('\n').filter(line => line.trim() !== '')
  const head = lines[0]?.startsWith('## ') ? lines[0].slice(3) : ''
  const branch = head.replace(/^No commits yet on /, '').split('...')[0]?.trim() ?? ''
  return { branch, changed: lines.filter(line => !line.startsWith('## ')).length }
}

/** The name the level 3 prompt is saved under in plans/: the ticket, else the id, else "prompt". */
export function planName(analysis: Analysis | null, original: string): string {
  const base = analysis?.ticket || ticketIn(original) || analysis?.id || 'prompt'
  return `${base}-prompt`
}

/** A model call that did not answer, said calmly; never the provider's own text. */
export function explain(reply: { reason: string; status?: number | null; error?: string }): string {
  if (reply.reason === 'aborted') return 'The model took too long to answer.'
  if (reply.reason === 'empty-reply') return 'The model answered with nothing.'
  if (reply.error === 'rate_limit') return 'The model is rate limited right now.'
  if (reply.error === 'overloaded') return 'The model is overloaded right now.'
  return typeof reply.status === 'number' ? `The model call failed (status ${reply.status}).` : 'The model could not be reached.'
}

/** Puts an upgrade first in the history, drops an identical older one, and keeps the last twenty. */
export function remember(history: readonly Upgrade[], upgrade: Upgrade): Upgrade[] {
  const others = history.filter(one => one.original !== upgrade.original || one.upgraded !== upgrade.upgraded)
  return [upgrade, ...others].slice(0, HISTORY_LIMIT)
}

/** The history as the store holds it, read back with nothing trusted. */
export function readHistory(stored: unknown): Upgrade[] {
  if (!Array.isArray(stored)) return []
  const history: Upgrade[] = []
  for (const item of stored) {
    if (!isRecord(item) || typeof item.original !== 'string' || typeof item.upgraded !== 'string') continue
    const added = Array.isArray(item.added) ? item.added.filter((one): one is string => typeof one === 'string') : []
    const one: Upgrade = { at: typeof item.at === 'number' ? item.at : 0, original: item.original, upgraded: item.upgraded, added }
    if (typeof item.level === 'number' && item.level >= 1 && item.level <= 3) one.level = item.level
    history.push(one)
  }
  return history.slice(0, HISTORY_LIMIT)
}
