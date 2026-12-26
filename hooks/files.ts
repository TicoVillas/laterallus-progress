// The Files card's pure rules: no $, so tests reach them directly.
// Adapted from filetree (MIT, Kurt Buhler); see THIRD_PARTY_NOTICES.md.
import type { Branch, FileNode, Files, FilesView, Heat, Listing } from '../types'

// Rows in sight at first, and how many each "more" adds; the drawing has a size limit.
export const ROWS = 15
export const ROWS_MAX = 120
// How long a file Claude touched stays lit.
export const HEAT_MS = 8_000
// How long after its last touch the rows leave a file and the folders opened for it close.
export const FOLLOW_MS = 10_000
// One command may touch thousands of files: this many are followed.
export const FOLLOW_MAX = 12

export const FIRST_VIEW: FilesView = { root: null, expanded: [], showHidden: true, column: 'size', limit: ROWS, selected: null, isLive: true, isTouchedOnly: false, folded: [], opened: {}, focus: null, isAway: false }

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

export const join = (dir: string, name: string) => (dir.endsWith('/') ? dir + name : `${dir}/${name}`)
export const inside = (root: string, path: string) => path === root || path.startsWith(root.endsWith('/') ? root : `${root}/`)
const isWindows = (path: string) => /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/.test(path)
// A path as the card keeps it, with `/` on every system. Only a Windows path changes: on the
// others a name may hold `\`. git and the tools may differ in the case of the drive.
export const slashed = (path: string) => (isWindows(path) ? path.replace(/\\/g, '/').replace(/^[a-z](?=:)/, c => c.toUpperCase()) : path)
// The same path as Windows writes it; null for one of another system.
export const windowsPath = (path: string) => (isWindows(path) ? path.replace(/\//g, '\\') : null)
// The top of a path is its own parent: `/`, `D:/` or `//server/share`.
export function dirname(path: string): string {
  const top = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+)/.exec(path)?.[0] ?? '/'
  const up = path.slice(0, Math.max(0, path.lastIndexOf('/')))
  return up.length < top.length ? top : up
}
export const basename = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

export function sorted(dir: string, entries: Listing): FileNode[] {
  return entries
    .map((e): FileNode => ({ path: join(dir, e.name), name: e.name, kind: e.isLink ? 'link' : e.kind === 'dir' ? 'dir' : 'file', size: e.size, mtime: e.mtimeMs, git: null, isIgnored: false, lines: null }))
    .sort((a, b) => (a.kind === 'dir' ? 0 : 1) - (b.kind === 'dir' ? 0 : 1) || collator.compare(a.name, b.name))
}

// The open folders that show: each has every folder above it open too.
export function openDirs(root: string, expanded: string[]): string[] {
  const open = new Set(expanded)
  const isShown = (dir: string): boolean => dir === root || (open.has(dir) && dir !== '/' && isShown(dirname(dir)))
  return expanded.filter(d => d !== root && inside(root, d) && isShown(d))
}

// The folders between the root and a path, the closest first.
export function above(root: string, path: string): string[] {
  const dirs: string[] = []
  if (inside(root, path)) for (let dir = dirname(path); dir !== root && inside(root, dir); dir = dirname(dir)) dirs.push(dir)
  return dirs
}

// The folders that stand open: the person's and the mod's or, with only touched files in
// sight, every folder above one.
export function standing(root: string, view: FilesView, touched: string[]): string[] {
  if (!view.isTouchedOnly) return view.expanded
  const folded = new Set(view.folded)
  return [...new Set(touched.flatMap(p => above(root, p)))].filter(d => !folded.has(d))
}

const isBuried = (path: string) => /\/(?:\.git|node_modules)\//.test(path)

// Opens the way to the files just touched and moves the rows to the last one.
export function reveal(view: FilesView, root: string, paths: string[], at: number): FilesView {
  const seen = paths.filter(p => inside(root, p) && p !== root && !isBuried(p)).slice(0, FOLLOW_MAX)
  if (!view.isLive || seen.length === 0) return view
  const expanded = new Set(view.expanded)
  const opened = { ...view.opened }
  for (const dir of seen.flatMap(p => above(root, p))) {
    // A folder the person opened stays theirs.
    if (!expanded.has(dir) || dir in opened) opened[dir] = at
    expanded.add(dir)
  }
  return { ...view, expanded: [...expanded], opened, focus: { path: seen.at(-1)!, at } }
}

// Closes what the mod opened, once nothing in it was touched for a while.
export function settle(view: FilesView, now: number): FilesView {
  const over = new Set(Object.entries(view.opened).filter(([, at]) => now - at >= FOLLOW_MS).map(([dir]) => dir))
  const isOver = view.focus !== null && now - view.focus.at >= FOLLOW_MS
  if (over.size === 0 && !isOver) return view
  return {
    ...view,
    expanded: view.expanded.filter(d => !over.has(d)),
    opened: Object.fromEntries(Object.entries(view.opened).filter(([dir]) => !over.has(dir))),
    focus: isOver ? null : view.focus,
  }
}

// What the person presses keeps the folders around it open.
export function claim(view: FilesView, path: string): FilesView {
  return { ...view, opened: Object.fromEntries(Object.entries(view.opened).filter(([dir]) => !inside(dir, path))) }
}

export type Row = { node: FileNode; depth: number; isOpen: boolean }

export function rowsOf(files: Files, view: FilesView, touched: string[]): Row[] {
  const open = new Set(standing(files.root, view, touched))
  const only = view.isTouchedOnly ? new Set(touched.flatMap(p => [p, ...above(files.root, p)])) : null
  const walk = (dir: string, depth: number): Row[] =>
    (files.dirs[dir] ?? [])
      .filter(n => (view.showHidden || !n.name.startsWith('.')) && (!only || only.has(n.path)))
      .flatMap(n => {
        const isOpen = n.kind === 'dir' && open.has(n.path)
        return [{ node: n, depth, isOpen }, ...(isOpen ? walk(n.path, depth + 1) : [])]
      })
  return walk(files.root, 0)
}

// The rows in sight: the first ones or, past them, those around the file being followed.
export function windowOf(rows: Row[], view: FilesView): { from: number; shown: Row[] } {
  const limit = Math.min(view.limit, ROWS_MAX)
  const at = view.focus ? rows.findIndex(r => r.node.path === view.focus!.path) : -1
  const from = at < limit ? 0 : Math.min(at - Math.floor(limit / 2), rows.length - limit)
  return { from, shown: rows.slice(from, from + limit) }
}

// The row each touched file lights: its own or, folded away, the closest folder in sight.
export function litRows(rows: Row[], heat: Heat[], now: number): Map<string, Heat['kind']> {
  const shown = new Set(rows.map(r => r.node.path))
  const lit = new Map<string, Heat['kind']>()
  for (const h of heat) {
    if (now - h.at >= HEAT_MS) continue
    let path = h.path
    while (!shown.has(path) && path !== dirname(path)) path = dirname(path)
    if (shown.has(path) && !(h.kind === 'read' && lit.has(path))) lit.set(path, h.kind)
  }
  return lit
}

export function sizeText(bytes: number): string {
  if (bytes < 1_024) return `${bytes} B`
  const unit = bytes < 1_024 ** 2 ? 1 : bytes < 1_024 ** 3 ? 2 : 3
  const n = bytes / 1_024 ** unit
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${['', 'KB', 'MB', 'GB'][unit]}`
}

export function ageText(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return 'now'
  if (min < 60) return `${min}m`
  if (min < 24 * 60) return `${Math.floor(min / 60)}h`
  const days = Math.floor(min / 1_440)
  return days < 365 ? `${days}d` : `${Math.floor(days / 365)}y`
}

function parseBranch(record: string): Branch {
  const body = record.slice(3)
  if (body.startsWith('HEAD (no branch)')) return { head: 'detached', hasUpstream: false, ahead: 0, behind: 0 }
  return {
    head: /^(?:No commits yet on |Initial commit on )?(.+?)(?:\.\.\.|\s|$)/.exec(body)?.[1] ?? body,
    hasUpstream: body.includes('...'),
    ahead: Number(/ahead (\d+)/.exec(body)?.[1] ?? 0),
    behind: Number(/behind (\d+)/.exec(body)?.[1] ?? 0),
  }
}

const PRIORITY = ['U', 'D', 'M', 'T', 'R', 'C', 'A', '?']
const stronger = (a: string | undefined, b: string) => (a && PRIORITY.indexOf(a) <= PRIORITY.indexOf(b) ? a : b)

export type GitState = {
  branch: Branch | null
  // By path, folders with the strongest mark among what they hold.
  marks: Map<string, string>
  untrackedDirs: Set<string>
  ignored: Set<string>
  counts: Files['counts']
}

function upTo(root: string, path: string, visit: (dir: string) => void): void {
  for (let dir = dirname(path); dir !== root && inside(root, dir) && dir !== '/'; dir = dirname(dir)) visit(dir)
}

// `git status --porcelain=v1 -b -z`, its paths from the repository's top; `prefix` is where
// the root sits in it.
export function parseStatus(stdout: string, root: string, prefix: string): GitState {
  const s: GitState = { branch: null, marks: new Map(), untrackedDirs: new Set(), ignored: new Set(), counts: { added: 0, modified: 0, deleted: 0 } }
  const parts = stdout.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!
    if (rec.startsWith('## ')) {
      s.branch = parseBranch(rec)
      continue
    }
    if (rec.length < 4) continue
    const xy = rec.slice(0, 2)
    const rel = rec.slice(3)
    // A rename carries its old path in the next record.
    if (/[RC]/.test(xy)) i++
    if (!rel.startsWith(prefix)) continue
    const path = join(root, rel.slice(prefix.length).replace(/\/$/, ''))
    if (xy === '!!') {
      s.ignored.add(path)
      continue
    }
    if (xy === '??' && rel.endsWith('/')) s.untrackedDirs.add(path)
    const isConflict = xy.includes('U') || xy === 'AA' || xy === 'DD'
    const mark = xy === '??' ? '?' : isConflict ? 'U' : ['D', 'M', 'R', 'C', 'A', 'T'].find(c => xy.includes(c))
    if (!mark) continue
    s.counts[mark === '?' || mark === 'A' ? 'added' : mark === 'D' ? 'deleted' : 'modified'] += 1
    s.marks.set(path, mark)
    upTo(root, path, dir => s.marks.set(dir, stronger(s.marks.get(dir), mark)))
  }
  return s
}

// `git diff HEAD --numstat -z`: lines added and removed, folders with their files' sum.
export function parseLines(stdout: string, root: string, prefix: string): Map<string, [number, number]> {
  const lines = new Map<string, [number, number]>()
  const parts = stdout.split('\0')
  for (let i = 0; i < parts.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i]!)
    if (!m) continue
    // A rename leaves the path out and gives the old and the new next.
    const rel = m[3] || (parts[(i += 2)] ?? '')
    if (!rel || !rel.startsWith(prefix)) continue
    const [add, del] = [Number(m[1]) || 0, Number(m[2]) || 0]
    const path = join(root, rel.slice(prefix.length))
    const sum = (p: string) => lines.set(p, [(lines.get(p)?.[0] ?? 0) + add, (lines.get(p)?.[1] ?? 0) + del])
    sum(path)
    upTo(root, path, sum)
  }
  return lines
}

// The files of `git status --porcelain=v1 -z -uall` that are on the disk.
export function changedPaths(stdout: string, root: string, prefix: string): string[] {
  const parts = stdout.split('\0')
  const paths: string[] = []
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i]!
    if (/[RC]/.test(rec.slice(0, 2))) i++
    const rel = rec.slice(3)
    if (rel.startsWith(prefix) && rel.length > prefix.length && !rec.slice(0, 2).includes('D')) paths.push(join(root, rel.slice(prefix.length)))
  }
  return paths
}

export const isCommit = (command: string) => /\bgit\b[^|;&\n]*\scommit\b/.test(command)

export function annotate(nodes: FileNode[], root: string, git: GitState, lines: Map<string, [number, number]>): FileNode[] {
  const isUnder = (path: string, set: Set<string>) => {
    if (set.size === 0) return false
    for (let p = path; p !== root && p !== '/'; p = dirname(p)) if (set.has(p)) return true
    return false
  }
  return nodes.map(n => ({
    ...n,
    git: git.marks.get(n.path) ?? (isUnder(n.path, git.untrackedDirs) ? '?' : null),
    isIgnored: isUnder(n.path, git.ignored),
    lines: lines.get(n.path) ?? null,
  }))
}
