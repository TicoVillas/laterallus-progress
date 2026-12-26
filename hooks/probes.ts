// What events do not carry: processes and the Codex plugin's records.
import type { EngineInterface } from 'claude-code'
import type { Outcome, Worker } from '../types'
import { parseNotice } from './core'
import type { Notice } from './core'
import { windowsPath } from './files'
import { userHome } from './files-io'

// Which of these output files some process still holds open. null where there is no
// telling: macOS has no /proc, and on Windows the one a Git shell shows lists only its own.
export async function probeOpenOutputs($: EngineInterface, paths: string[]): Promise<Set<string> | null> {
  if (paths.some(p => windowsPath(p) !== null)) return null
  const script = '[ -d /proc/self/fd ] || exit 3; all=$(ls -l /proc/[0-9]*/fd 2>/dev/null); for p in "$@"; do case "$all" in *"-> $p"*) printf "%s\\n" "$p";; esac; done'
  const r = await $.process.run(['sh', '-c', script, 'sh', ...paths], { timeoutMs: 5_000 }).catch(() => null)
  return r && r.exitCode === 0 ? new Set(r.stdout.split('\n').filter(Boolean)) : null
}

// A record that only grows is read from where the last look stopped; the first one starts
// this close to its end.
const FIRST_LOOK = 8 * 1_048_576
// The most one read brings.
const READ_MAX = 4 * 1_048_576
const looks = new Map<string, { at: number; rest: string }>()

async function readGrown($: EngineInterface, path: string, take: (line: string) => void): Promise<void> {
  const { size } = await $.fs.stat(path)
  let { at, rest } = looks.get(path) ?? { at: Math.max(0, size - FIRST_LOOK), rest: '' }
  while (at < size) {
    const length = Math.min(READ_MAX, size - at)
    const lines = (rest + (await $.fs.read(path, { offset: at, length }))).split('\n')
    at += length
    rest = lines.pop()!
    lines.forEach(take)
  }
  looks.set(path, { at, rest })
}

// The first file under a folder whose name passes, the last names first: the newest, where
// folders are dates.
async function findFile($: EngineInterface, dir: string, isIt: (name: string) => boolean): Promise<string | null> {
  const entries = await $.fs.list(dir).catch(() => [])
  const file = entries.find(e => e.kind === 'file' && isIt(e.name))
  if (file) return `${dir}/${file.name}`
  for (const name of entries.filter(e => e.kind === 'dir').map(e => e.name).sort().reverse()) {
    const found = await findFile($, `${dir}/${name}`, isIt)
    if (found) return found
  }
  return null
}

const places = new Map<string, string>()

async function placeOf($: EngineInterface, dir: string, end: string): Promise<string | null> {
  const known = places.get(dir + end)
  if (known) return known
  const found = await findFile($, dir, name => name.endsWith(end))
  if (found) places.set(dir + end, found)
  return found
}

type Dated = Notice & { at: number }
const recorded = new Map<string, Dated[]>()

// The results the transcript recorded for these tasks, Claude's own or an agent's: a notice
// that lands mid-turn, or on an agent, reaches no event a mod hears.
export async function readNotices($: EngineInterface, owner: string | null, ids: string[]): Promise<Dated[]> {
  const { transcriptPath } = await $.session.info()
  if (!transcriptPath || ids.length === 0) return []
  const path = owner === null ? transcriptPath : await placeOf($, `${transcriptPath.replace(/\.jsonl$/, '')}/subagents`, `agent-${owner}.jsonl`)
  if (!path) return []
  const notices = recorded.get(path) ?? []
  recorded.set(path, notices)
  await readGrown($, path, line => {
    if (!line.includes('<task-id>') || !line.includes('<status>') || !/"type": ?"(?:attachment|queue-operation|user)"/.test(line)) return
    const at = Date.parse(/"timestamp": ?"([^"]+)"/.exec(line)?.[1] ?? '')
    // One line may carry several notices.
    for (const part of line.split('<task-notification>')) {
      const n = parseNotice(part)
      if (n && at) notices.push({ ...n, at })
    }
  })
  return notices.filter(n => ids.includes(n.id))
}

// The end of a file, however large.
export async function readTail($: EngineInterface, path: string, bytes: number): Promise<string> {
  const { size } = await $.fs.stat(path)
  return $.fs.read(path, { offset: Math.max(0, size - bytes), length: bytes })
}

type CodexRecord = {
  id: string
  kindLabel?: string
  status?: string
  phase?: string
  createdAt?: string
  completedAt?: string
  threadId?: string
}

export type CodexState = { jobId: string; phase: string | null; status: Outcome; endedAt: number | null; model: string | null; tokens: number | null }

const PHASES: Record<string, string> = {
  queued: 'Queued',
  starting: 'Starting',
  reviewing: 'Reviewing',
  investigating: 'Investigating',
  editing: 'Editing',
  finalizing: 'Wrapping up',
}

// The state of each run, from the jobs the Codex plugin records.
export async function readCodexJobs($: EngineInterface, running: Worker[], claimedIds: string[]): Promise<Map<string, CodexState>> {
  const found = new Map<string, CodexState>()
  const home = await userHome($)
  if (!home) return found
  const state = `${home}/.claude/plugins/data/codex-openai-codex/state`
  const projects = await $.fs.list(state).catch(() => [])
  const lists = await Promise.all(
    projects.map(p => {
      const dir = `${state}/${p.name}/jobs`
      return $.fs.list(dir).then(l => l.filter(e => e.name.endsWith('.json')).map(e => ({ path: `${dir}/${e.name}`, at: e.mtimeMs })), () => [])
    }),
  )
  const newest = lists.flat().sort((a, b) => b.at - a.at).slice(0, 8)
  const records: CodexRecord[] = []
  for (const { path } of newest) {
    try {
      records.push(JSON.parse(await $.fs.read(path)) as CodexRecord)
    } catch {
      // being rewritten right now: the next read gets it
    }
  }
  const claimed = new Set(claimedIds)
  for (const w of running) {
    const rec = w.jobId
      ? records.find(r => r.id === w.jobId)
      : records.find(r => !claimed.has(r.id) && w.title === `Codex ${r.kindLabel ?? ''}` && Date.parse(r.createdAt ?? '') >= w.startedAt - 5_000)
    if (!rec) continue
    claimed.add(rec.id)
    const status: Outcome = rec.status === 'completed' ? 'ok' : rec.status === 'failed' ? 'fail' : rec.status === 'cancelled' ? 'cancel' : 'running'
    const spent = await codexUsage($, home, rec.threadId).catch(() => null)
    found.set(w.id, {
      jobId: rec.id,
      phase: status === 'running' && rec.phase ? (PHASES[rec.phase] ?? rec.phase) : null,
      status,
      endedAt: Date.parse(rec.completedAt ?? '') || null,
      model: spent?.model ?? null,
      tokens: spent?.tokens ?? null,
    })
  }
  return found
}

const spending = new Map<string, { model: string | null; tokens: number | null }>()

// The model and the tokens of a run, by the last record of each in Codex's own session.
async function codexUsage($: EngineInterface, home: string, threadId: string | undefined): Promise<{ model: string | null; tokens: number | null } | null> {
  if (!threadId || !/^[0-9a-f-]+$/i.test(threadId)) return null
  const dir = (await $.env.get('CODEX_HOME').catch(() => undefined)) || `${home}/.codex`
  const path = await placeOf($, `${dir}/sessions`, `-${threadId}.jsonl`)
  if (!path) return null
  const spent = spending.get(path) ?? { model: null, tokens: null }
  spending.set(path, spent)
  await readGrown($, path, line => {
    spent.model = [...line.matchAll(/"model":"([^"]*)"/g)].at(-1)?.[1] ?? spent.model
    const usage = [...line.matchAll(/"total_token_usage":\{[^}]*\}/g)].at(-1)?.[0]
    if (!usage) return
    const n = (key: string) => Number(new RegExp(`"${key}":(\\d+)`).exec(usage)?.[1] ?? 0)
    spent.tokens = n('input_tokens') - n('cached_input_tokens') + n('output_tokens') || spent.tokens
  })
  return spent
}
