import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionCost, SessionContextUsage, SessionRateLimit, Timer } from 'claude-code'

import type { FilesView, Heat, Job, Outcome, Runner, Usage, Worker } from '../types'
import { probeOpenOutputs, readCodexJobs, readNotices, readTail } from './probes'
import { applyPlan, codexKind, isShell, parseNotice, toolText } from './core'
import type { Notice } from './core'
import { COLORS, pickName } from './agents'
import { demoView, DEMO_MS } from './demo'
import { band, draw } from './draw'
import type { View } from './draw'
import { claim, dirname, FIRST_VIEW, HEAT_MS, inside, isCommit, reveal, ROWS, ROWS_MAX, settle, slashed } from './files'
import { committedSince, homeOf, measureDir, openFile, readFiles, repoOf, writtenSince } from './files-io'
import type { FilesAct } from './files-view'
import { OUTPUT_MAX, parseTests, testCommand } from './test-results'

const PANE = 'laterallus-cockpit'
const TITLE = 'Laterallus Cockpit'

const now = atom({ plugin: 'laterallus-cockpit', key: 'now' } as const, 0)
const mainTokens = atom({ plugin: 'laterallus-cockpit', key: 'mainTokens' } as const, 0)
const roundFrom = atom({ plugin: 'laterallus-cockpit', key: 'roundFrom' } as const, 0)
const live = atom({ plugin: 'laterallus-cockpit', key: 'live' } as const, { model: null, effort: null, action: null }, { shape: 'live-1' })
const turn = atom({ plugin: 'laterallus-cockpit', key: 'turn' } as const, null, { shape: 'turn-1' })
const usage = atom({ plugin: 'laterallus-cockpit', key: 'usage' } as const, null, { shape: 'usage-1' })
const plans = atom({ plugin: 'laterallus-cockpit', key: 'plans' } as const, [], { shape: 'plans-2' })
const workers = atom({ plugin: 'laterallus-cockpit', key: 'workers' } as const, [], { shape: 'workers-4' })
const jobs = atom({ plugin: 'laterallus-cockpit', key: 'jobs' } as const, [], { shape: 'jobs-1' })
const waits = atom({ plugin: 'laterallus-cockpit', key: 'waits' } as const, [], { shape: 'waits-1' })
const trail = atom({ plugin: 'laterallus-cockpit', key: 'trail' } as const, [], { shape: 'trail-1' })
const folds = atom({ plugin: 'laterallus-cockpit', key: 'folds' } as const, {})
const doneView = atom({ plugin: 'laterallus-cockpit', key: 'doneView' } as const, { round: 0, from: null, isOpen: false }, { shape: 'done-view-1' })
const tests = atom({ plugin: 'laterallus-cockpit', key: 'tests' } as const, null, { shape: 'tests-1' })
const testsView = atom({ plugin: 'laterallus-cockpit', key: 'testsView' } as const, { run: '', from: null, open: null }, { shape: 'tests-view-1' })
const demoFrom = atom({ plugin: 'laterallus-cockpit', key: 'demoFrom' } as const, null)
const demoHold = atom({ plugin: 'laterallus-cockpit', key: 'demoHold' } as const, null)
const files = atom({ plugin: 'laterallus-cockpit', key: 'files' } as const, null, { shape: 'files-1' })
const filesView = atom({ plugin: 'laterallus-cockpit', key: 'filesView' } as const, FIRST_VIEW, { shape: 'files-view-2' })
const dirSizes = atom({ plugin: 'laterallus-cockpit', key: 'dirSizes' } as const, {})
const heat = atom({ plugin: 'laterallus-cockpit', key: 'heat' } as const, [], { shape: 'heat-2' })
const touched = atom({ plugin: 'laterallus-cockpit', key: 'touched' } as const, [])

// Keeps those running and the last 100 that ended.
function capped<T extends { endedAt: number | null }>(list: T[]): T[] {
  let over = list.filter(x => x.endedAt !== null).length - 100
  return over <= 0 ? list : list.filter(x => x.endedAt === null || over-- <= 0)
}

function toUsage(u: { context: SessionContextUsage; rateLimits: SessionRateLimit[]; cost?: SessionCost }): Usage {
  return {
    tokens: u.context.tokens ?? null,
    window: u.context.window,
    percent: u.context.percent ?? null,
    limits: u.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
    cost: u.cost?.usd ?? null,
  }
}

// A free name and the palette's next color.
function identity(list: Worker[]): Pick<Worker, 'name' | 'color'> {
  return { name: pickName(list.map(w => w.name)), color: list.filter(w => w.kind === 'agent').length % COLORS.length }
}

async function stamp($: EngineInterface): Promise<number> {
  const t = await $.clock.now()
  await update($, now, () => t)
  return t
}

async function endJob($: EngineInterface, n: Notice, t: number): Promise<void> {
  const job = (await read($, jobs)).find(j => j.id === n.id)
  if (!job) return
  if (job.tests !== undefined && job.endedAt === null && job.output && n.status !== 'cancel') void noteTests($, job.id, job.tests, await readTail($, job.output, OUTPUT_MAX).catch(() => ''), t).catch(() => {})
  // A reported result corrects what the probe only knew had ended, never the reverse.
  await update($, jobs, list => list.map(j => (j.id === n.id && (j.endedAt === null || j.status === 'unknown') ? { ...j, endedAt: j.endedAt ?? t, status: n.status, note: n.note } : j)))
  // A Codex run ends with the task that carries it, unless its own record says so first.
  if (!(await read($, workers)).some(w => w.taskId === n.id && w.endedAt === null)) return
  await followCodex($, t)
  await update($, workers, list => list.map(w => (w.taskId === n.id && w.endedAt === null ? { ...w, endedAt: t, status: n.status, action: null } : w)))
}

// The Tests card keeps the latest run, whoever ran it.
async function noteTests($: EngineInterface, id: string, hint: Runner | null, output: string, t: number): Promise<void> {
  const run = parseTests(output, hint)
  if (run) await update($, tests, () => ({ ...run, id, at: t }))
}

// What a command printed: the whole of it is on disk where Claude's copy was cut short.
async function outputOf($: EngineInterface, res: { text?: string }, out: Record<string, unknown>): Promise<string> {
  const path = out.persistedOutputPath
  const whole = typeof path === 'string' ? await readTail($, path, OUTPUT_MAX).catch(() => null) : null
  return whole ?? (typeof res.text === 'string' && res.text ? res.text : [out.stdout, out.stderr].filter(x => typeof x === 'string').join('\n'))
}

// The clock: every second while something runs; idle, once a minute, for the countdowns
// to the limits' resets.
let ticker: Timer | null = null
let isTicking = false
let ticks = 0

async function isBusy($: EngineInterface): Promise<boolean> {
  if ((await read($, demoFrom)) !== null) return true
  const t = await read($, turn)
  if (t && t.endedAt === null) return true
  return (await read($, workers)).some(w => w.endedAt === null) || (await read($, jobs)).some(j => j.endedAt === null)
}

async function tick($: EngineInterface): Promise<void> {
  if (isTicking) return
  isTicking = true
  try {
    ticks += 1
    if (ticks % FILES_EVERY === 0) void refreshFiles($).catch(() => {})
    await settleFiles($)
    const busy = await isBusy($)
    if (!busy && ticks % 60 !== 0) return
    const t = await stamp($)
    const demo = await read($, demoFrom)
    if (demo !== null && (await read($, demoHold)) === null && t - demo > DEMO_MS) await update($, demoFrom, () => null)
    if (busy && ticks % 3 === 0) await followCodex($, t)
    if (busy && ticks % 5 === 0) await followJobs($, t)
  } finally {
    isTicking = false
  }
}

// The end of a shell or monitor nobody announced: an agent's never is, and on a Team or
// Enterprise account neither is one that lands mid-turn. What the transcript recorded says
// how it went; without a record, all there is to say is that it ended.
const UNKNOWN = { status: 'unknown', note: 'ended, check the result' } as const
// A record may come a little after the end.
const RECORD_MS = 10 * 60_000
// Ended this long after its record, it was a process the command left behind, and the
// record speaks only for the command.
const LEFT_MS = 30_000

async function followJobs($: EngineInterface, t: number): Promise<void> {
  const list = await read($, jobs)
  const running = list.filter(j => j.endedAt === null)
  const shells = running.filter(j => j.output !== null && t - j.startedAt > 5_000)
  const open = shells.length > 0 ? await probeOpenOutputs($, shells.map(j => j.output!)) : null
  const isOver = (j: Job) => (j.deadline !== null && t > j.deadline + 5_000) || (open !== null && shells.includes(j) && !open.has(j.output!))
  const over = running.filter(isOver)
  // Those with nothing to probe end only by their record, and when it says.
  const blind = running.filter(j => !over.includes(j) && (j.output === null || (open === null && shells.includes(j))))
  const late = list.filter(j => j.endedAt !== null && j.status === 'unknown' && t - j.endedAt < RECORD_MS)
  const asked = [...over, ...blind, ...late]
  if (asked.length === 0) return
  const owners = [...new Set(asked.map(j => j.owner ?? null))]
  const notices = (await Promise.all(owners.map(o => readNotices($, o, asked.filter(j => (j.owner ?? null) === o).map(j => j.id)).catch(() => [])))).flat()
  for (const j of asked) {
    const n = notices.find(x => x.id === j.id)
    if (n && (blind.includes(j) || (j.endedAt ?? t) - n.at < LEFT_MS)) await endJob($, n, blind.includes(j) ? Math.max(j.startedAt, n.at) : t)
    else if (over.includes(j)) await endJob($, { id: j.id, ...UNKNOWN }, t)
  }
}

async function followCodex($: EngineInterface, t: number): Promise<void> {
  const list = await read($, workers)
  const running = list.filter(w => w.kind === 'codex' && w.endedAt === null)
  if (running.length === 0) return
  const found = await readCodexJobs($, running, list.flatMap(w => (w.jobId ? [w.jobId] : [])))
  if (found.size === 0) return
  await update($, workers, all =>
    all.map(w => {
      const f = found.get(w.id)
      if (!f || w.endedAt !== null) return w
      return { ...w, jobId: f.jobId, action: f.phase, model: f.model ?? w.model, tokens: f.tokens ?? w.tokens, status: f.status, endedAt: f.status === 'running' ? null : (f.endedAt ?? t) }
    }),
  )
}

// The Files card reads again after a tool, on a press and every few seconds; reads asked
// for meanwhile become one more.
let isReading = false
let isStale = false
let isMeasuring = false
const FILES_EVERY = 10

async function refreshFiles($: EngineInterface): Promise<void> {
  if (isReading) {
    isStale = true
    return
  }
  isReading = true
  try {
    do {
      isStale = false
      const next = await readFiles($, await read($, filesView), await read($, touched))
      // Writing the same again would only redraw.
      if (JSON.stringify(next) !== JSON.stringify(await read($, files))) await update($, files, () => next)
    } while (isStale)
  } finally {
    isReading = false
  }
  void measureFiles($).catch(() => {})
}

// Sizes the folders in sight that have no size yet.
async function measureFiles($: EngineInterface): Promise<void> {
  const f = await read($, files)
  if (isMeasuring || !f || (await read($, filesView)).column !== 'size') return
  const known = await read($, dirSizes)
  const missing = Object.values(f.dirs).flat().filter(n => n.kind === 'dir' && known[n.path] === undefined).map(n => n.path)
  if (missing.length === 0) return
  isMeasuring = true
  try {
    // One at a time, so that a huge folder holds back only itself; -1 marks one that could
    // not be measured, so it is not tried again until the person refreshes.
    for (const dir of missing.slice(0, 60)) {
      const size = await measureDir($, f.root, dir).catch(() => null)
      await update($, dirSizes, all => ({ ...all, [dir]: size ?? -1 }))
    }
  } finally {
    isMeasuring = false
  }
}

// Lights the files a tool is on and shows where they are.
async function light($: EngineInterface, paths: string[], kind: Heat['kind']): Promise<void> {
  if (paths.length === 0) return
  const t = await stamp($)
  const some = paths.slice(0, 40)
  await update($, heat, list => [...list.filter(h => !some.includes(h.path) && t - h.at < HEAT_MS), ...some.map(path => ({ path, kind, at: t }))].slice(-40))
  const root = await rootOf($)
  await update($, filesView, v => reveal(v, root, some, t))
  await refreshFiles($)
}

async function noteTouched($: EngineInterface, paths: string[]): Promise<void> {
  const known = new Set(await read($, touched))
  const fresh = paths.filter(p => !known.has(p))
  if (fresh.length === 0) return
  await update($, touched, list => [...list, ...fresh].slice(-1_000))
  if ((await read($, filesView)).isTouchedOnly) await refreshFiles($)
}

// What a command that began at `since` wrote or committed.
async function followCommand($: EngineInterface, command: string, since: number): Promise<void> {
  const root = await rootOf($)
  const written = await writtenSince($, root, since)
  const committed = isCommit(command) ? await committedSince($, root, since) : []
  await noteTouched($, [...written, ...committed])
  await light($, written, 'write')
  await light($, committed, 'commit')
}

// Files go dark and the folders opened for them close a while after their last touch.
async function settleFiles($: EngineInterface): Promise<void> {
  const list = await read($, heat)
  const view = await read($, filesView)
  if (list.length === 0 && view.focus === null && Object.keys(view.opened).length === 0) return
  const t = await stamp($)
  if (list.some(h => t - h.at >= HEAT_MS)) await update($, heat, l => l.filter(h => t - h.at < HEAT_MS))
  if (settle(view, t) !== view) await update($, filesView, v => settle(v, t))
}

async function rootOf($: EngineInterface): Promise<string> {
  return (await read($, filesView)).root ?? (await homeOf($))
}

// Claude's second write in a row in another repository takes the tree there, and the same
// brings it back. A folder the person went to stays.
let elsewhere = { top: '', count: 0 }
let heldUntil = 0

async function followRepo($: EngineInterface, path: string, t: number): Promise<void> {
  const view = await read($, filesView)
  const home = await homeOf($)
  if (!view.isLive || (view.root !== null && !view.isAway) || t < heldUntil) return
  if (inside(view.root ?? home, path)) {
    elsewhere = { top: '', count: 0 }
    return
  }
  if (/^(?:\/private)?\/tmp\/|^\/(?:private\/)?var\/folders\/|\/AppData\/Local\/Temp\/|\/\.claude\//.test(path) && !inside(home, path)) return
  const top = inside(home, path) ? home : await repoOf($, dirname(path))
  // The repository this session sits inside is not another one.
  if (!top || (top !== home && inside(top, home))) return
  elsewhere = { top, count: elsewhere.top === top ? elsewhere.count + 1 : 1 }
  if (elsewhere.count < 2) return
  elsewhere = { top: '', count: 0 }
  await update($, filesView, v => ({ ...settle(v, Infinity), root: top === home ? null : top, isAway: top !== home, limit: ROWS }))
  await light($, [path], 'write')
}

// The buttons that keep their choice in the next sessions.
type Prefs = Partial<Pick<FilesView, 'showHidden' | 'column' | 'isLive'>>
const PREFS = 'files'

async function loadPrefs($: EngineInterface): Promise<void> {
  const p = (await $.store.get(PREFS)) as Prefs | undefined
  if (!p || typeof p !== 'object') return
  await update($, filesView, v => ({
    ...v,
    showHidden: typeof p.showHidden === 'boolean' ? p.showHidden : v.showHidden,
    column: p.column === 'age' || p.column === 'size' ? p.column : v.column,
    isLive: typeof p.isLive === 'boolean' ? p.isLive : v.isLive,
  }))
}

let lastPress = { path: '', at: 0 }

async function actOnFiles($: EngineInterface, a: FilesAct): Promise<void> {
  // The demo's files are not on the disk.
  if ((await read($, demoFrom)) !== null) return
  const f = await read($, files)
  if (typeof a === 'object') {
    if (a.isDir) {
      const flip = (list: string[]) => (list.includes(a.open) ? list.filter(d => d !== a.open) : [...list, a.open])
      await update($, filesView, v => ({ ...claim(v, a.open), selected: a.open, ...(v.isTouchedOnly ? { folded: flip(v.folded) } : { expanded: flip(v.expanded) }) }))
      return refreshFiles($)
    }
    // One press selects; a second right after it opens.
    const t = await $.clock.now()
    const isDouble = lastPress.path === a.open && t - lastPress.at < 600
    lastPress = { path: a.open, at: isDouble ? 0 : t }
    await update($, filesView, v => ({ ...claim(v, a.open), selected: a.open }))
    if (isDouble) await openFile($, a.open)
    return
  }
  if (a === 'refresh') await update($, dirSizes, () => ({}))
  if (a === 'home') heldUntil = (await $.clock.now()) + 120_000
  await update($, filesView, (v): FilesView => {
    if (a === 'up') return { ...settle(v, Infinity), root: f ? dirname(f.root) : v.root, isAway: false, limit: ROWS }
    if (a === 'home') return { ...settle(v, Infinity), root: null, isAway: false, limit: ROWS }
    if (a === 'hidden') return { ...v, showHidden: !v.showHidden }
    if (a === 'column') return { ...v, column: v.column === 'size' ? 'age' : 'size' }
    if (a === 'touched') return { ...v, isTouchedOnly: !v.isTouchedOnly, folded: [], limit: ROWS }
    if (a === 'live') return { ...settle(v, Infinity), isLive: !v.isLive }
    if (a === 'top') return { ...v, focus: null }
    if (a === 'more') return { ...v, limit: Math.min(ROWS_MAX, v.limit + ROWS) }
    if (a === 'less') return { ...v, limit: ROWS }
    // Expanding opens the first level, without hidden and ignored folders.
    if (a === 'fold') return { ...v, opened: {}, expanded: v.expanded.length > 0 || !f ? [] : (f.dirs[f.root] ?? []).filter(n => n.kind === 'dir' && !n.isIgnored && !n.name.startsWith('.')).map(n => n.path) }
    return v
  })
  if (a === 'hidden' || a === 'column' || a === 'live') {
    const { showHidden, column, isLive } = await read($, filesView)
    await $.store.set(PREFS, { showHidden, column, isLive } satisfies Prefs).catch(() => {})
  }
  if (a !== 'more' && a !== 'less' && a !== 'top') await refreshFiles($)
}

// What the pane and the band draw: the session, or a frame of the demo.
async function viewOf($: EngineInterface, hasCost: boolean): Promise<View> {
  const at = await read($, now)
  const demo = await read($, demoFrom)
  const shared = { folds: await read($, folds), doneView: await read($, doneView), testsView: await read($, testsView), hasCost }
  if (demo !== null) return { ...demoView((await read($, demoHold)) ?? Math.max(0, at - demo), at), ...shared }
  const f = await read($, files)
  return {
    ...shared,
    isDemo: false,
    now: at,
    mainTokens: await read($, mainTokens),
    live: await read($, live),
    turn: await read($, turn),
    usage: await read($, usage),
    plans: await read($, plans),
    workers: await read($, workers),
    jobs: await read($, jobs),
    waits: await read($, waits),
    trail: await read($, trail),
    tests: await read($, tests),
    roundFrom: await read($, roundFrom),
    files: f ? { files: f, view: await read($, filesView), sizes: await read($, dirSizes), heat: await read($, heat), touched: await read($, touched) } : null,
  }
}

export const register: Register = (on, options) => {
  const hasCost = options.showCost === true

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    try {
      await $.command.register({ name: 'cockpit', description: 'Open Laterallus Cockpit; `demo` plays every state with sample data, `demo 38` holds it at second 38', argumentHint: '[demo [second] | stop]', immediate: true })
      await stamp($)
      const u = await $.session.usage()
      await update($, usage, () => toUsage(u))
      ticker?.cancel()
      ticker = $.clock.every(1_000, () => void tick($).catch(() => {}))
    } catch {
      // only a display: the session goes on without it
    }
    await loadPrefs($).catch(() => {})
    void refreshFiles($).catch(() => {})
    void $.ui.open({ id: PANE, title: TITLE }).catch(() => {})
    return started
  })

  // A cleared conversation touched nothing yet.
  on('session.end', { reason: 'clear' }, async ($, e, next) => {
    await update($, touched, () => []).catch(() => {})
    await update($, heat, () => []).catch(() => {})
    await update($, tests, () => null).catch(() => {})
    await update($, filesView, v => settle(v, Infinity)).catch(() => {})
    return next(e)
  })

  on('command.run', { command: 'cockpit' }, async ($, e) => {
    const word = e.args.trim().toLowerCase()
    if (word === 'stop') {
      await update($, demoFrom, () => null)
      return { text: 'Demo ended; the cockpit is back to your session.' }
    }
    const demo = /^demo(?:\s+(\d{1,2}))?$/.exec(word)
    const hold = demo?.[1] ? Math.min(Number(demo[1]) * 1_000, DEMO_MS) : null
    if (demo) {
      const t = await stamp($)
      await update($, demoHold, () => hold)
      await update($, demoFrom, () => t)
    }
    const opened = await $.ui.open({ id: PANE, title: TITLE })
    if (demo && opened.isPlaced) return { text: hold !== null ? `Demo held at ${hold / 1000}s, with sample data. /cockpit stop ends it.` : `Playing a ${DEMO_MS / 1000}-second demo with sample data. /cockpit stop ends it early.` }
    return { text: opened.isPlaced ? `${TITLE} opened.` : `${TITLE} did not open: ${opened.reason}` }
  })

  // A new conversation starts from zero; the limits are the account's and stay.
  on('command.run', { command: 'clear' }, async ($, e, next) => {
    const res = await next(e)
    try {
      await update($, turn, () => null)
      await update($, plans, () => [])
      await update($, workers, () => [])
      await update($, jobs, list => list.filter(j => j.endedAt === null && j.kind !== 'workflow'))
      await update($, waits, () => [])
      await update($, trail, () => [])
      await update($, mainTokens, () => 0)
      await update($, live, l => ({ ...l, action: null }))
    } catch {
      // only a display
    }
    return res
  })

  on('session.measure', async ($, e, next) => {
    try {
      await update($, usage, () => toUsage(e))
    } catch {
      // only a display
    }
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    try {
      const n = e.origin?.kind === 'task-notification' ? parseNotice(e.text) : null
      if (n) await endJob($, n, await $.clock.now())
      // Notices and other sessions start turns too; only a person's request opens a round.
      const kind = e.origin?.kind
      if (kind === 'composer' || kind === 'bridge' || kind === 'sdk') {
        const t = await stamp($)
        await update($, roundFrom, () => t)
      }
    } catch {
      // only a display
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    try {
      const t = await stamp($)
      if (e.agentId) {
        // An agent resumed by a message runs again.
        const id = e.agentId
        await update($, workers, list => list.map(w => (w.id === id && w.endedAt !== null ? { ...w, endedAt: null, status: 'running' as const, seenAt: t } : w)))
      } else {
        const cost = (await read($, usage))?.cost ?? 0
        await update($, turn, () => ({ startedAt: t, endedAt: null, isAborted: false, tools: 0, edits: 0, errors: 0, agents: 0, costFrom: cost }))
        await update($, live, l => ({ ...l, action: null }))
        await update($, trail, () => [])
      }
    } catch {
      // only a display
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    try {
      if (!e.agentId) await update($, live, l => ({ ...l, model: e.model, effort: e.effort === undefined ? null : String(e.effort) }))
    } catch {
      // only a display
    }
    const r = yield* next(e)
    try {
      const u = r.usage
      // New input, cache writes and output; a cache read repeats the context.
      const n = u ? u.input_tokens + u.cache_creation_input_tokens + u.output_tokens : 0
      if (e.agentId) {
        const t = await $.clock.now()
        await update($, workers, list => list.map(w => (w.id === e.agentId ? { ...w, seenAt: t, tokens: w.tokens + n, model: u?.model ?? w.model } : w)))
      } else if (n > 0) await update($, mainTokens, x => x + n)
    } catch {
      // only a display
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    try {
      const t = await stamp($)
      const loop = e.agentId ?? null
      await update($, waits, list => list.filter(w => w.loop !== loop))
      if (loop) {
        const status: Outcome = e.isAborted ? 'cancel' : e.reason === 'answer' ? 'ok' : 'fail'
        await update($, workers, list => capped(list.map(w => (w.id === loop && w.endedAt === null ? { ...w, endedAt: t, status, action: null } : w))))
      } else {
        await update($, turn, x => (x ? { ...x, endedAt: t, isAborted: e.isAborted } : x))
        await update($, live, l => ({ ...l, action: null }))
      }
    } catch {
      // only a display
    }
    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    const res = await next(e)
    if (res.deny !== undefined || !res.agentId) return res
    try {
      const t = await stamp($)
      const plan = (await read($, plans)).at(-1)
      const step = plan?.endedAt === null && !e.parentAgentId ? (plan.steps.find(s => s.status === 'in_progress')?.name ?? null) : null
      const w: Worker = {
        id: res.agentId,
        kind: 'agent',
        ...identity(await read($, workers)),
        title: e.description || e.subagentType,
        model: res.model,
        tokens: 0,
        action: null,
        seenAt: t,
        startedAt: t,
        endedAt: null,
        status: 'running',
        step,
        plan: null,
        jobId: null,
        taskId: null,
      }
      // Its first step, or even its end, may have come first; no duplicates.
      await update($, workers, list => (list.some(x => x.id === w.id) ? list : [...list, w]))
      await update($, turn, x => (x ? { ...x, agents: x.agents + 1 } : x))
    } catch {
      // only a display
    }
    return res
  })

  // A request that needs a person: in at the verdict, out when the call is let through
  // (tool.run) or ends (tool.call).
  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    try {
      const id = e.tool_use_id
      if (id && verdict.decision === 'ask') {
        const since = await $.clock.now()
        const text = toolText(e.tool, (e.input ?? {}) as Record<string, unknown>)
        await update($, waits, list => [...list.filter(w => w.id !== id), { id, loop: e.agentId ?? null, text, since, isJudging: false }])
      }
    } catch {
      // only a display
    }
    return verdict
  })

  on('tool.judge', async ($, e, next) => {
    const judging = (is: boolean) =>
      update($, waits, list => list.map(w => (w.id === e.tool_use_id ? { ...w, isJudging: is } : w))).catch(() => {})
    await judging(true)
    const verdict = await next(e)
    await judging(false)
    return verdict
  })

  on('tool.run', async ($, e, next) => {
    try {
      const id = e.tool_use_id
      if ((await read($, waits)).some(w => w.id === id)) await update($, waits, list => list.filter(w => w.id !== id))
      if (e.tool === 'AskUserQuestion' || e.tool === 'ExitPlanMode') {
        const since = await $.clock.now()
        const text = toolText(e.tool, {})
        await update($, waits, list => [...list, { id, loop: e.agentId ?? null, text, since, isJudging: false }])
      }
    } catch {
      // only a display
    }
    return next(e)
  })

  // The tool always runs; the bookkeeping around it never blocks it.
  on('tool.call', async ($, e, next) => {
    const args = e as unknown as Record<string, unknown>
    const id = e.tool_use_id
    const loop = e.agentId ?? null
    const codexId = `codex-${id}`
    let isCodex = false
    let from = 0
    let file: string | null = null
    try {
      const t = await $.clock.now()
      from = t
      const text = toolText(e.tool, args)
      if (loop) await update($, workers, list => list.map(w => (w.id === loop ? { ...w, action: text, seenAt: t } : w)))
      else await update($, live, l => ({ ...l, action: { id, text, at: t } }))
      const given = e.tool === 'NotebookEdit' ? args.notebook_path : args.file_path
      const path = typeof given === 'string' ? slashed(given) : null
      if (path !== null && (e.tool === 'Read' || e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit')) {
        void light($, [path], e.tool === 'Read' ? 'read' : 'write').catch(() => {})
        file = path
      }
      const kind = isShell(e.tool) ? codexKind(String(args.command ?? '')) : null
      if (kind) {
        isCodex = true
        const w: Worker = { id: codexId, kind: 'codex', ...identity(await read($, workers)), title: `Codex ${kind}`, model: null, tokens: 0, action: null, seenAt: t, startedAt: t, endedAt: null, status: 'running', step: null, plan: null, jobId: null, taskId: null }
        await update($, workers, list => [...list, w])
      }
    } catch {
      // only a display
    }

    const res = await next(e)

    try {
      const t = await stamp($)
      const isOk = res.deny === undefined && !res.isError
      const out = (isOk && res.result && typeof res.result === 'object' ? res.result : {}) as Record<string, unknown>

      if ((await read($, waits)).some(w => w.id === id)) await update($, waits, list => list.filter(w => w.id !== id))
      if (loop) await update($, workers, list => list.map(w => (w.id === loop ? { ...w, action: null, seenAt: t } : w)))
      else {
        await update($, live, l => (l.action?.id === id ? { ...l, action: null } : l))
        await update($, trail, list => [...list, { id, text: toolText(e.tool, args), isOk, ms: from ? t - from : 0 }].slice(-5))
      }

      if (isOk && file !== null) {
        void noteTouched($, [file]).catch(() => {})
        // An agent's writes do not take the tree away: several may work in several places.
        if (e.tool !== 'Read' && !loop) void followRepo($, file, t).catch(() => {})
      }
      if (isShell(e.tool) && from) void followCommand($, String(args.command ?? ''), from).catch(() => {})
      if (isShell(e.tool) || e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit') void refreshFiles($).catch(() => {})

      const isEdit = isOk && (e.tool === 'Edit' || e.tool === 'Write' || e.tool === 'NotebookEdit')
      await update($, turn, x => (x && x.endedAt === null ? { ...x, tools: x.tools + 1, edits: x.edits + (isEdit ? 1 : 0), errors: x.errors + (isOk ? 0 : 1) } : x))

      if (isCodex) {
        await followCodex($, t)
        // With no record of a job still running, the command's end is the run's end.
        const taskId = typeof out.backgroundTaskId === 'string' ? out.backgroundTaskId : null
        const status: Outcome = res.deny !== undefined ? 'cancel' : isOk ? 'ok' : 'fail'
        await update($, workers, list => list.map(w => {
          if (w.id !== codexId || w.endedAt !== null) return w
          return taskId ? { ...w, taskId } : !isOk || w.jobId === null ? { ...w, endedAt: t, status, action: null } : w
        }))
      }

      const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
      const task = str(out.backgroundTaskId) ?? (e.tool === 'Monitor' || e.tool === 'Workflow' ? str(out.taskId) : null)
      if (task) {
        const kind = e.tool === 'Monitor' ? 'monitor' : e.tool === 'Workflow' ? 'workflow' : 'shell'
        const ms = Number(out.timeoutMs ?? 0)
        const title = kind === 'workflow' ? (str(out.workflowName) ?? 'Workflow') : toolText(e.tool === 'Monitor' ? 'Bash' : e.tool, args)
        const output = kind === 'shell' ? str(out.backgroundOutputPath) : null
        const deadline = kind === 'monitor' && ms > 0 && !out.persistent ? t + ms : null
        const runner = kind === 'shell' ? testCommand(String(args.command ?? '')) : undefined
        const job: Job = { id: task, kind, title, startedAt: t, endedAt: null, status: 'running', note: null, output, deadline, ...(loop ? { owner: loop } : {}), ...(runner === undefined ? {} : { tests: runner }) }
        await update($, jobs, list => capped([...list.filter(j => j.id !== task), job]))
      }
      // One that fails its tests ends in an error, with its output all the same.
      if (isShell(e.tool) && !task && res.deny === undefined) {
        const runner = testCommand(String(args.command ?? ''))
        const raw = (res.result && typeof res.result === 'object' ? res.result : {}) as Record<string, unknown>
        if (runner !== undefined) await noteTests($, id, runner, await outputOf($, res as { text?: string }, raw), t)
      }
      if (isOk && e.tool === 'TaskStop') {
        const stopped = str(args.task_id) ?? str(args.shell_id)
        if (stopped) await endJob($, { id: stopped, status: 'cancel', note: 'stopped' }, t)
      }

      if (isOk && loop) {
        const own = (w: Worker) => applyPlan(w.plan ? [w.plan] : [], e.tool, args, res.result, t).at(-1) ?? null
        const w = (await read($, workers)).find(x => x.id === loop)
        if (w && own(w) !== w.plan) await update($, workers, list => list.map(x => (x.id === loop ? { ...x, plan: own(x) } : x)))
      }
      if (isOk && !loop) {
        const before = await read($, plans)
        if (applyPlan(before, e.tool, args, res.result, t) !== before) await update($, plans, p => applyPlan(p, e.tool, args, res.result, t))
      }
    } catch {
      // only a display
    }
    return res
  })

  // A press on a name that gleams, which its own module hears.
  on('ui.message', async ($, e, next) => {
    const open = (e.data as { open?: unknown } | null)?.open
    if (typeof open !== 'string') return next(e)
    const node = Object.values((await read($, files))?.dirs ?? {}).flat().find(n => n.path === open)
    if (node) await actOnFiles($, { open: node.path, isDir: node.kind === 'dir' }).catch(() => {})
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const toggle = (key: string, isFolded: boolean) => update($, folds, f => ({ ...f, [key]: isFolded }))
    return draw($.ui.resolve(e) as never, e.surface, e.props.placement === 'widget', await viewOf($, hasCost), toggle, a => actOnFiles($, a).catch(() => {}), d => update($, doneView, () => d), t => update($, testsView, () => t))
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const v = await viewOf($, hasCost)
    if (v.plans.length === 0 && v.workers.length === 0 && v.mainTokens === 0) return next(e)
    // With a question open there, the engine takes only plain rows, its own below them.
    const below = e.props.hasSurvey ? await next(e) : null
    return band($.ui.resolve(e) as never, e.surface === 'desktop' && !e.props.hasSurvey, v, below)
  })
}
