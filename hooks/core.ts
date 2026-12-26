// The cockpit's pure rules: no $, so tests reach them directly.
import type { Limit, Outcome, Plan, Step, StepStatus, Wait, Worker } from '../types'

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h > 0 ? 2 : 1, '0')
  const ss = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

// A rough duration: `2d 3h`, `16h`, `2h 05m`, `12m`.
export function span(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  const d = Math.floor(min / 1440)
  const h = Math.floor((min % 1440) / 60)
  if (d > 0) return `${d}d ${h}h`
  if (h >= 10) return `${h}h`
  return h > 0 ? `${h}h ${String(min % 60).padStart(2, '0')}m` : `${min}m`
}

export function short(n: number): string {
  if (n >= 999_500) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  return n >= 1_000 ? `${Math.round(n / 1_000)}k` : String(n)
}

// `claude-opus-5-5` reads `Opus 5.5`; any other id stays as it came.
export function modelText(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:\[.*\])?$/.exec(id)
  if (!m) return id
  return `${m[1]!.charAt(0).toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ''}`
}

const line = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160)
const base = (p: unknown) => (typeof p === 'string' ? (p.split(/[\\/]/).pop() ?? '') : '')

// The tools that run a command; Windows may have either.
export const isShell = (tool: string) => tool === 'Bash' || tool === 'PowerShell'

// What a tool is doing. A Bash command is never shown whole, as it may carry a
// credential: its description stands for it, or the program's name alone.
export function toolText(tool: string, args: Record<string, unknown>): string {
  const str = (k: string) => (typeof args[k] === 'string' ? line(args[k] as string) : '')
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return str('description') || `Running ${/^[\w./-]+(?=\s|$)/.exec(str('command'))?.[0] ?? 'a command'}`
    case 'Read':
      return `Reading ${base(args.file_path)}`
    case 'Edit':
      return `Editing ${base(args.file_path)}`
    case 'Write':
      return `Writing ${base(args.file_path)}`
    case 'NotebookEdit':
      return `Editing ${base(args.notebook_path)}`
    case 'Grep':
    case 'Glob':
      return 'Searching the project'
    case 'WebSearch':
      return 'Searching the web'
    case 'WebFetch':
      return `Reading ${/^https?:\/\/(?![^/?#]*@)([^/:?#]+)/.exec(str('url'))?.[1] ?? 'a page'}`
    case 'Agent':
      return `Agent: ${str('description')}`
    case 'Skill':
      return `Skill ${str('skill')}`
    case 'AskUserQuestion':
      return 'A question for you'
    case 'ExitPlanMode':
      return 'A plan for you to approve'
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool)
  return mcp ? `${mcp[2]!.replace(/_/g, ' ')} · ${mcp[1]!.replace(/_/g, ' ')}` : tool
}

const WINDOW_MS: Record<string, number> = { five_hour: 5 * 3_600_000, seven_day: 7 * 86_400_000 }
export type Level = 'ok' | 'warn' | 'high'
export type Pace = {
  used: number
  level: Level
  // Where even use would be by now, 0 to 1; null where there is no telling.
  even: number | null
  text: string
  isShort: boolean
}

export function levelOf(percent: number): Level {
  return percent >= 90 ? 'high' : percent >= 75 ? 'warn' : 'ok'
}

// Whether the limit lasts until it resets, at the average rate since its window began.
export function pace(l: Limit, now: number): Pace {
  const used = l.percentUsed
  const level = levelOf(used)
  const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN
  const size = WINDOW_MS[l.kind]
  if (Number.isNaN(reset)) return { used, level, even: null, text: '', isShort: false }
  const left = reset - now
  if (left <= 0) return { used, level: 'ok', even: null, text: 'reset', isShort: false }
  const renews = `resets in ${span(left)}`
  if (!size) return { used, level, even: null, text: renews, isShort: false }
  const elapsed = Math.max(0, size - left)
  const even = Math.min(1, elapsed / size)
  if (used >= 100) return { used, level: 'high', even, text: renews, isShort: true }
  // Early in the window, or with little used, a projection is only noise.
  const lasts = even >= 0.05 && used >= 30 ? ((100 - used) * elapsed) / used : Infinity
  if (lasts < left) return { used, level: level === 'high' ? 'high' : 'warn', even, text: `runs out in ~${span(lasts)}`, isShort: true }
  return { used, level, even, text: renews, isShort: false }
}

// A permission request counts after a moment: auto mode settles nearly all of them
// itself, and nobody waits for you while its classifier decides.
export function visibleWaits(waits: Wait[], now: number): Wait[] {
  return waits.filter(w => !w.isJudging && now - w.since >= 1_500)
}

// An agent with no tool running and no sign of life for two minutes needs a look.
export function isSilent(w: Worker, now: number): boolean {
  return w.kind === 'agent' && w.status === 'running' && w.action === null && now - w.seenAt >= 120_000
}

export function timeOfDay(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

// How far an agent got, 0 to 1. Its own task list says it exactly. Without one it is an
// estimate against how long agents of its kind took before it: it slows down near the end
// and only a finished agent fills the bar.
export function progressOf(w: Worker, all: Worker[], now: number): number {
  if (w.status === 'ok') return 1
  if (w.plan && w.plan.steps.length > 0) {
    return Math.min(0.95, Math.max(0.04, w.plan.steps.filter(s => s.status === 'completed').length / w.plan.steps.length))
  }
  const took = all
    .filter(x => x.kind === w.kind && x.status === 'ok' && x.endedAt !== null && x.endedAt <= w.startedAt)
    .map(x => x.endedAt! - x.startedAt)
    .sort((a, b) => a - b)
  const usual = Math.max(10_000, took[Math.floor(took.length / 2)] ?? 60_000)
  return 0.9 * (1 - Math.exp((-1.6 * Math.max(0, (w.endedAt ?? now) - w.startedAt)) / usual))
}

export type Notice = { id: string; status: Exclude<Outcome, 'running'>; note: string | null }

export function parseNotice(text: string): Notice | null {
  const id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1]
  const word = /<status>([^<]+)<\/status>/.exec(text)?.[1]
  if (!id || !word) return null
  const code = /exit code (\d+)/.exec(text)?.[1]
  if (word === 'completed') return { id, status: 'ok', note: null }
  if (word === 'failed') return { id, status: 'fail', note: code ? `exit ${code}` : 'failed' }
  if (word === 'killed' || word === 'stopped') return { id, status: 'cancel', note: 'stopped' }
  return null
}

function setStatus(s: Step, status: StepStatus, now: number): Step {
  if (s.status === status) return s
  return { ...s, status, startedAt: status === 'pending' ? null : (s.startedAt ?? now), endedAt: status === 'completed' ? now : null }
}

const newStep = (id: string, name: string): Step => ({ id, name, status: 'pending', startedAt: null, endedAt: null })

// The part of the list that fits: the oldest done tasks fold into one line and, if it is
// still too long, so does the pending tail. The current task always stays.
export function windowed(steps: Step[], max: number): { hiddenDone: number; shown: Step[]; hiddenNext: number } {
  if (steps.length <= max) return { hiddenDone: 0, shown: steps, hiddenNext: 0 }
  const first = steps.findIndex(s => s.status !== 'completed')
  const from = Math.min(Math.max(0, (first < 0 ? steps.length : first) - 1), steps.length - max)
  return { hiddenDone: from, shown: steps.slice(from, from + max), hiddenNext: steps.length - from - max }
}

// The Agents card. Every agent at work shows; the finished ones fill the places left
// up to CROWD, and never more than DONE_MAX. Above CROWD, each agent takes fewer lines.
export const CROWD = 6
export const DONE_MAX = 4
export const doneSlots = (working: number): number => Math.max(0, Math.min(DONE_MAX, CROWD - working))

// The `size` items in sight, from the one with id `from`, and where the arrows lead:
// an id, null for the start of the list, or undefined where there is no more. Held by
// id, so the rows being read stay put when another agent finishes.
export function pageOf<T extends { id: string }>(list: T[], from: string | null, size: number): { first: number; shown: T[]; prev: string | null | undefined; next: string | undefined } {
  const at = Math.max(0, list.findIndex(x => x.id === from))
  const first = Math.min(at, Math.max(0, list.length - size))
  const back = first - size
  return {
    first,
    shown: list.slice(first, first + size),
    prev: first === 0 ? undefined : back <= 0 ? null : list[back]!.id,
    next: list[first + size] ? list[Math.min(first + size, list.length - size)]!.id : undefined,
  }
}

type Item = { content: string; status: StepStatus }

function settle(p: Plan, now: number): Plan {
  const isDone = p.steps.length > 0 && p.steps.every(s => s.status === 'completed')
  return { ...p, endedAt: isDone ? (p.endedAt ?? now) : null }
}

const fresh = (now: number): Plan => ({ title: null, steps: [], startedAt: now, endedAt: null, isCanceled: false })

// Applies a plan tool to the plans, the last being the current one. The same list back
// when the tool touches no plan.
export function applyPlan(plans: Plan[], tool: string, args: Record<string, unknown>, result: unknown, now: number): Plan[] {
  const last = plans[plans.length - 1]
  const open = last && last.endedAt === null ? last : undefined
  const put = (p: Plan) => [...(open ? plans.slice(0, -1) : plans), settle(p, now)].slice(-50)
  const title = typeof args.intro === 'string' && args.intro ? line(args.intro) : null
  const replace = (items: Item[], isNew: boolean) => {
    // A task that stays on the list keeps its times.
    const old = isNew ? [] : (open?.steps ?? [])
    const steps = items.map((x, i) => {
      const name = line(x.content)
      return setStatus({ ...(old.find(s => s.name === name) ?? newStep('', name)), id: `s${i}` }, x.status, now)
    })
    if (steps.length === 0) return plans
    if (!open || !isNew) return put({ ...(open ?? fresh(now)), ...(title ? { title } : {}), steps })
    return [...plans.slice(0, -1), { ...open, endedAt: now, isCanceled: true }, settle({ ...fresh(now), title, steps }, now)].slice(-50)
  }

  if (tool === 'TodoWrite' && Array.isArray(args.todos)) {
    const todos = args.todos as { content: string; activeForm?: string; status: StepStatus }[]
    return replace(todos.map(t => ({ content: t.activeForm || t.content, status: t.status })), false)
  }
  if (tool === 'TaskCreate') {
    const id = (result as { task?: { id?: string } } | undefined)?.task?.id
    if (!id) return plans
    const p = open ?? fresh(now)
    return put({ ...p, steps: [...p.steps, newStep(id, line(String(args.subject ?? '')))] })
  }
  if (tool === 'TaskUpdate' && last) {
    // Also reopens a finished plan, when the task is one of its own.
    if (!last.steps.some(s => s.id === args.taskId)) return plans
    const steps =
      args.status === 'deleted'
        ? last.steps.filter(s => s.id !== args.taskId)
        : last.steps.map(s => (s.id === args.taskId && args.status ? setStatus(s, args.status as StepStatus, now) : s))
    return [...plans.slice(0, -1), settle({ ...last, steps }, now)]
  }
  if (tool === 'mcp__ccd_turn__update_plan') {
    if (Array.isArray(args.items)) {
      const items = args.items as Item[]
      return replace(items, args.scope !== 'continuation' && items.every(i => i.status !== 'completed'))
    }
    if (!open) return plans
    let steps = open.steps
    const mark = (i: number, status: StepStatus) => {
      steps = steps.map((s, j) => (j === i ? setStatus(s, status, now) : s))
    }
    if (args.advance) {
      const cur = steps.findIndex(s => s.status === 'in_progress')
      const nxt = steps.findIndex((s, i) => i > cur && s.status === 'pending')
      if (cur >= 0) mark(cur, 'completed')
      if (nxt >= 0) mark(nxt, 'in_progress')
    }
    for (const n of Array.isArray(args.done) ? (args.done as number[]) : []) mark(n - 1, 'completed')
    if (typeof args.start === 'number') mark(args.start - 1, 'in_progress')
    return put({ ...open, steps })
  }
  if (tool === 'mcp__ccd_turn__wrap_up' && open) {
    return put({ ...open, steps: open.steps.map(s => setStatus(s, 'completed', now)) })
  }
  return plans
}

// The Codex plugin runs `node …/codex-companion.mjs review`, `adversarial-review` or `task`.
// Only at the start of a command: the same words inside a script or a string are not a run.
export function codexKind(command: string): string | null {
  const k = /(?:^|[\n;&|(])\s*(?:\w+=\S*\s+)*node\s+(?:"[^"\n]*codex-companion\.mjs"|'[^'\n]*codex-companion\.mjs'|[^\s"']*codex-companion\.mjs)\s+(adversarial-review|review|task)(?=\s|"|'|$)/.exec(command)?.[1]
  return k === undefined ? null : k === 'task' ? 'rescue' : k
}
