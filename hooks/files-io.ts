// What the Files card reads from the disk and from git. It writes nothing.
import type { EngineInterface } from 'claude-code'
import type { FileNode, Files, FilesView } from '../types'
import { annotate, changedPaths, inside, join, openDirs, parseLines, parseStatus, slashed, sorted, standing, windowsPath } from './files'

// A folder with more entries than this shows the first ones.
const ENTRIES_MAX = 400
// Past this many changed files, a command's own are not looked for one by one.
const STATS_MAX = 300

// The session's own folder.
export async function homeOf($: EngineInterface): Promise<string> {
  return slashed(await $.session.root())
}

function git($: EngineInterface, dir: string, ...args: string[]): Promise<string | null> {
  return $.process.run(['git', '--no-optional-locks', '-C', dir, ...args], { timeoutMs: 15_000 }).then(r => (r.exitCode === 0 ? r.stdout : null), () => null)
}

// Reads the folders in sight and their git state; null when the root cannot be read.
export async function readFiles($: EngineInterface, view: FilesView, touched: string[]): Promise<Files | null> {
  const kept = new Set(touched)
  const home = await homeOf($)
  const root = view.root ?? home
  const list = async (dir: string): Promise<FileNode[] | null> => sorted(dir, await $.fs.list(dir)).filter((n, i) => i < ENTRIES_MAX || kept.has(n.path))
  const open = openDirs(root, standing(root, view, touched))
  const [top, ...rest] = await Promise.all([root, ...open].map(dir => list(dir).catch(() => null)))
  if (!top) return null
  const dirs: Record<string, FileNode[]> = { [root]: top }
  // A folder that is gone, or that cannot be read, shows empty.
  open.forEach((dir, i) => (dirs[dir] = rest[i] ?? []))

  const files: Files = { root, isHome: root === home, dirs, branch: null, counts: { added: 0, modified: 0, deleted: 0 } }
  const prefix = await git($, root, 'rev-parse', '--show-prefix')
  if (prefix === null) return files
  const [status, diff] = await Promise.all([
    git($, root, 'status', '--porcelain=v1', '-b', '-z', '--ignored=traditional', '--untracked-files=normal', '--', '.'),
    git($, root, 'diff', 'HEAD', '--numstat', '-z', '--', '.'),
  ])
  if (status === null) return files
  const state = parseStatus(status, root, prefix.trim())
  const lines = parseLines(diff ?? '', root, prefix.trim())
  return {
    ...files,
    dirs: Object.fromEntries(Object.entries(dirs).map(([dir, nodes]) => [dir, annotate(nodes, root, state, lines)])),
    branch: state.branch,
    counts: state.counts,
  }
}

// The files a command that began at `since` changed, by git's list and their times.
export async function writtenSince($: EngineInterface, root: string, since: number): Promise<string[]> {
  const [prefix, status] = await Promise.all([git($, root, 'rev-parse', '--show-prefix'), git($, root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--', '.')])
  if (prefix === null || status === null) return []
  const paths = changedPaths(status, root, prefix.trim())
  if (paths.length > STATS_MAX) return []
  const times = await Promise.all(paths.map(p => $.fs.stat(p).then(s => s.mtimeMs, () => 0)))
  return paths.filter((_, i) => times[i]! >= since)
}

// The files of the last commit, if it was made after `since`.
export async function committedSince($: EngineInterface, root: string, since: number): Promise<string[]> {
  const [prefix, at, names] = await Promise.all([git($, root, 'rev-parse', '--show-prefix'), git($, root, 'log', '-1', '--format=%ct'), git($, root, 'diff-tree', '--root', '--no-commit-id', '--name-only', '-r', '-z', 'HEAD')])
  // git's times have no fractions of a second.
  if (prefix === null || !at || !names || (Number(at) + 1) * 1_000 <= since) return []
  const from = prefix.trim()
  return names.split('\0').filter(n => n.length > from.length && n.startsWith(from)).map(n => join(root, n.slice(from.length)))
}

export async function repoOf($: EngineInterface, dir: string): Promise<string | null> {
  const top = (await git($, dir, 'rev-parse', '--show-toplevel'))?.trim()
  return top ? slashed(top) : null
}

// The person's own folder. On Windows a Git shell writes HOME its own way.
export async function userHome($: EngineInterface): Promise<string | null> {
  const home = (await $.env.get('USERPROFILE').catch(() => undefined)) || (await $.env.get('HOME').catch(() => undefined))
  return home ? slashed(home) : null
}

// A folder that takes longer than this shows no size.
const MEASURE_MS = 20_000
// Folders listed at a time.
const LISTS = 32

// What the files under a folder add up to, in bytes; null when it cannot be told. The home
// folder and above are too big to measure.
export async function measureDir($: EngineInterface, root: string, dir: string): Promise<number | null> {
  const home = await userHome($)
  if (home && inside(root, home)) return null
  // It holds while a folder is awaited too: one on a lost network drive may never answer.
  const tooLong = $.clock.sleep(MEASURE_MS).then(() => null)
  let bytes = 0
  let left = [dir]
  while (left.length > 0) {
    const some = left.slice(0, LISTS)
    left = left.slice(LISTS)
    const lists = await Promise.race([tooLong, Promise.all(some.map(d => $.fs.list(d).catch(() => null)))])
    if (!lists || (some[0] === dir && !lists[0])) return null
    lists.forEach((list, i) => {
      for (const e of list ?? []) {
        // A link is neither, so none is followed.
        if (e.kind === 'dir') left.push(join(some[i]!, e.name))
        else bytes += e.size
      }
    })
  }
  return bytes
}

// Opens a file in its default app. Windows would run a script instead of opening it, so
// there Explorer only shows where the file is.
export async function openFile($: EngineInterface, path: string): Promise<void> {
  const onWindows = windowsPath(path)
  if (onWindows) {
    // Explorer's exit code says nothing: it is 1 even when all went well.
    const shown = await $.process.run(['explorer.exe', '/select,', onWindows], { timeoutMs: 10_000 }).catch(() => null)
    if (!shown) $.ui.toast('Could not show the file')
    return
  }
  const script = 'if command -v xdg-open >/dev/null; then exec setsid -f xdg-open "$1" </dev/null >/dev/null 2>&1; else exec open "$1"; fi'
  const r = await $.process.run(['sh', '-c', script, 'sh', path], { timeoutMs: 10_000 }).catch(() => null)
  if (!r || r.exitCode !== 0) $.ui.toast('Could not open the file')
}
