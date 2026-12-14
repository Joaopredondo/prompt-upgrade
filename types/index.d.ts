/** One multiple-choice question the model asked about a rough prompt. */
export type Question = {
  text: string
  /** Two to four short options. */
  options: string[]
}

/** Where one question stands: still open, answered with `text`, or skipped. */
export type Answer = {
  state: 'open' | 'answered' | 'skipped'
  text: string
}

/** What the pane is showing. The four tracked steps are reading, questions, rewriting and review. */
export type Step = 'idle' | 'compose' | 'reading' | 'questions' | 'rewriting' | 'review' | 'error' | 'history'

/** One upgrade from the rough prompt to Run, held for the session so a reload picks it back up. */
export type Flow = {
  step: Step
  /** Grows with every model call and every restart: an answer for an older run is ignored. */
  runId: number
  original: string
  questions: Question[]
  /** One per question, in order. */
  answers: Answer[]
  /** The question whose "Other" field is open, or -1. */
  otherAt: number
  upgraded: string
  /** The details the rewrite added, one short line each. */
  added: string[]
  /** Which model call failed, when the step is `error`. */
  failedAt: '' | 'questions' | 'rewrite'
  failure: string
  /** A quiet line under the review's buttons (the copy's outcome). */
  note: string
  /** True for a review reopened from the history: nothing to put back on leaving. */
  isFromHistory: boolean
  /** The analysis of the request (Analysis), kept for the generation and for a reload. Null before it. */
  analysis: Analysis | null
  /** What the mod read of the environment (skills, agents, MCP, CLIs, git), as the model gets it. */
  env: string
  /** The ticket the request names, read from the tracker and put in words for the model; '' when not read. */
  ticket?: string
  /** The generator's reading of the request, shown in the review. */
  interpretation: string
  /** Complexity: 1 simple, 2 intermediate, 3 complex; 0 when unknown (an upgrade from 0.1). */
  level: number
  /** Where the prompt was also written (level 3), or ''. */
  savedTo: string
}

/** What the first model call makes of a rough request, before any question is asked. */
export type Analysis = {
  objective: string
  interpretation: string
  /** 1 to 3. */
  level: number
  levelReason: string
  changesCode: boolean
  /** A ticket key written in the request itself, or ''. Never one the model made up. */
  ticket: string
  /** A short kebab-case id for names and the file, when there is no ticket. */
  id: string
  mechanism: string
  roles: string[]
  implicit: string[]
  risks: string[]
  assumptions: string[]
  /** False when neither the request nor a ticket says what changes: the mod then asks the scope. */
  scopeKnown?: boolean
  /** The scope was not known: a level 2 prompt that stops before coding if the task turns out to be level 3. */
  gate?: boolean
}

/** One finished upgrade, as the history keeps it. */
export type Upgrade = {
  at: number
  original: string
  upgraded: string
  added: string[]
  /** 0 for an upgrade kept before levels existed. */
  level?: number
}

declare module 'claude-code' {
  interface PluginState {
    'prompt-upgrade': {
      flow: Flow
      isAuto: boolean
      history: Upgrade[]
      /** Set by Edit: the next prompt typed in the prompt box is the edited upgrade and goes straight through. */
      isEditPassing: boolean
    }
  }
}
