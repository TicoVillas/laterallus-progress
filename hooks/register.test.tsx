import { describe, expect, mock, test } from 'claude-code/testing'

import type { TestBody } from 'claude-code/testing'
import { applyPlan, codexKind, doneSlots, pace, pageOf, parseNotice, progressOf, span, toolText, visibleWaits, windowed } from './core'
import { demoView } from './demo'
import type { FileNode, Worker } from '../types'
import { changedPaths, claim, dirname, FIRST_VIEW, inside, isCommit, litRows, openDirs, parseLines, parseStatus, reveal, rowsOf, settle, sizeText, slashed, windowOf } from './files'
import { materialOf } from './file-icons'
import * as outputs from './test-outputs'
import { parseTests, testCommand } from './test-results'

const T0 = Date.UTC(2026, 11, 22, 12, 0, 0)
const H = 3_600_000
const pane = (placement: 'dock' | 'widget') =>
  ({
    plugin: 'laterallus-cockpit',
    component: 'Pane',
    requestId: 'laterallus-cockpit',
    props: { title: 'Laterallus Cockpit', isFocused: false, bodyColumns: 48, placement, scroll: { offset: 0, bodyRows: 40 }, view: {} },
  }) as const

describe('rules', () => {
  test('a limit that runs out before it resets warns; one that lasts shows its reset', () => {
    const at = (h: number) => new Date(T0 + h * H).toISOString()
    // 2h30 of 5h gone, 80% used: 38 minutes left at this rate.
    const short = pace({ kind: 'five_hour', percentUsed: 80, resetsAt: at(2.5) }, T0)
    expect(short.isShort).toBe(true)
    expect(short.text).toBe('runs out in ~38m')
    const fine = pace({ kind: 'five_hour', percentUsed: 40, resetsAt: at(2.5) }, T0)
    expect(fine.isShort).toBe(false)
    expect(fine.even).toBe(0.5)
    expect(fine.text).toBe('resets in 2h 30m')
    // Early in the window: no projection, however high the rate.
    expect(pace({ kind: 'five_hour', percentUsed: 35, resetsAt: at(4.9) }, T0).isShort).toBe(false)
    expect(pace({ kind: 'five_hour', percentUsed: 90, resetsAt: at(-1) }, T0).text).toBe('reset')
    expect(pace({ kind: 'seven_day', percentUsed: 5 }, T0).text).toBe('')
    expect(span(51 * H)).toBe('2d 3h')
  })

  test('a command never shows its arguments', () => {
    expect(toolText('Bash', { command: 'curl -H "Authorization: Bearer abc" x' })).toBe('Running curl')
    expect(toolText('Bash', { command: 'TOKEN=abc deploy' })).toBe('Running a command')
    expect(toolText('Bash', { command: 'x', description: 'Run the tests' })).toBe('Run the tests')
    expect(toolText('Read', { file_path: '/a/b/c.ts' })).toBe('Reading c.ts')
    expect(toolText('WebFetch', { url: 'https://example.com/x?token=1' })).toBe('Reading example.com')
    expect(toolText('WebFetch', { url: 'https://user:secret@example.com' })).toBe('Reading a page')
  })

  test('the desktop plan advances, ends and gives way to another', () => {
    const U = 'mcp__ccd_turn__update_plan'
    const items = (a: string, b: string) => [{ content: a, status: 'in_progress' }, { content: b, status: 'pending' }]
    let p = applyPlan([], U, { items: items('A', 'B'), scope: 'first_task' }, null, 1)
    p = applyPlan(p, U, { advance: true }, null, 2)
    expect(p[0]!.steps.map(s => s.status)).toEqual(['completed', 'in_progress'])
    const next = applyPlan(p, U, { items: items('C', 'D'), scope: 'new_task' }, null, 3)
    expect(next.length).toBe(2)
    expect(next[0]!.isCanceled).toBe(true)
    const done = applyPlan(p, 'mcp__ccd_turn__wrap_up', {}, null, 4)
    expect(done[0]!.endedAt).toBe(4)
    expect(applyPlan(done, 'Read', {}, null, 5)).toBe(done)
  })

  test('the list keeps its times and, when long, never hides the current task', () => {
    const t = (status: string) => [{ content: 'A', status: 'completed' }, { content: 'B', status }]
    const a = applyPlan([], 'TodoWrite', { todos: t('in_progress') }, null, 10)
    const b = applyPlan(a, 'TodoWrite', { todos: t('completed') }, null, 50)
    expect(b[0]!.steps[1]).toEqual({ id: 's1', name: 'B', status: 'completed', startedAt: 10, endedAt: 50 })
    const long = Array.from({ length: 20 }, (_, i) => ({ id: `${i}`, name: `${i}`, status: i < 12 ? 'completed' : i === 12 ? 'in_progress' : 'pending', startedAt: null, endedAt: null }) as const)
    const w = windowed([...long], 5)
    expect(w.hiddenDone).toBe(11)
    expect(w.shown.map(s => s.name)).toEqual(['11', '12', '13', '14', '15'])
    expect(w.hiddenNext).toBe(4)
  })

  test('an agent bar only moves forward, and only a finished one is full', () => {
    const w = { id: 'a', kind: 'agent', name: 'A', color: 0, title: 't', model: null, tokens: 0, action: null, seenAt: 0, startedAt: 100_000, endedAt: null, status: 'running', step: null, plan: null, jobId: null, taskId: null } as Worker
    const at = [0, 5, 20, 60, 600].map(s => progressOf(w, [w], 100_000 + s * 1_000))
    expect(at[0]).toBe(0)
    for (let i = 1; i < at.length; i++) expect(at[i]!).toBeGreaterThan(at[i - 1]!)
    expect(at.at(-1)!).toBeLessThan(0.91)
    // Paced by the agents before it, not by one that ends meanwhile.
    const quick = { ...w, id: 'b', startedAt: 0, endedAt: 12_000, status: 'ok' } as Worker
    expect(progressOf(w, [quick, w], 112_000)).toBeGreaterThan(progressOf(w, [w], 112_000))
    expect(progressOf(w, [{ ...quick, endedAt: 101_000 }, w], 112_000)).toBe(progressOf(w, [w], 112_000))
    expect(progressOf({ ...w, endedAt: 101_000, status: 'ok' }, [], 0)).toBe(1)
    // Its own task list is exact.
    const steps = (['completed', 'in_progress', 'pending', 'pending'] as const).map((status, i) => ({ id: `${i}`, name: `${i}`, status, startedAt: null, endedAt: null }))
    expect(progressOf({ ...w, plan: { title: null, steps, startedAt: 0, endedAt: null, isCanceled: false } }, [], 900_000)).toBe(0.25)
  })

  test('finished agents fill the places left, and the page holds while others finish', () => {
    expect([10, 7, 6, 5, 4, 3, 2, 1, 0].map(doneSlots)).toEqual([0, 0, 0, 1, 2, 3, 4, 4, 4])
    const list = (...ids: number[]) => ids.map(i => ({ id: `${i}` }))
    const nine = list(9, 8, 7, 6, 5, 4, 3, 2, 1)
    const top = pageOf(nine, null, 4)
    expect([top.prev, top.next]).toEqual([undefined, '5'])
    const mid = pageOf(nine, '5', 4)
    expect(mid.shown.map(x => x.id)).toEqual(['5', '4', '3', '2'])
    expect([mid.prev, mid.next]).toEqual([null, '4'])
    // The last page is a full one.
    const last = pageOf(nine, '4', 4)
    expect([last.shown.length, last.prev, last.next]).toEqual([4, '8', undefined])
    expect(pageOf([{ id: '10' }, ...nine], '5', 4).shown).toEqual(mid.shown)
    expect(pageOf(nine, 'gone', 4).first).toBe(0)
    expect(pageOf(nine, null, 0).shown).toEqual([])
  })

  test('notices, Codex and requests', () => {
    expect(parseNotice('<task-id>b1</task-id><status>failed</status><summary>x failed (exit code 2)</summary>')).toEqual({ id: 'b1', status: 'fail', note: 'exit 2' })
    expect(parseNotice('hi')).toBeNull()
    expect(codexKind('node "/x/codex-companion.mjs" review --wait')).toBe('review')
    expect(codexKind('cd /x && node "/a b/codex-companion.mjs" task --write')).toBe('rescue')
    expect(codexKind('node /x/codex-companion.mjs task-resume-candidate')).toBeNull()
    // A script that only mentions it is not a run.
    expect(codexKind('cat > t.ts <<E\nexpect(kind(\'node "/x/codex-companion.mjs" review\'))\nE')).toBeNull()
    const w = { id: 'a', loop: null, text: 't', since: 0, isJudging: false }
    expect(visibleWaits([w], 500).length).toBe(0)
    expect(visibleWaits([w], 2_000).length).toBe(1)
    expect(visibleWaits([{ ...w, isJudging: true }], 9_000).length).toBe(0)
  })
})

describe('files', () => {
  test('Windows paths take `/`; elsewhere `\\` is part of a name', () => {
    expect(slashed('d:\\work\\shop\\src\\a.ts')).toBe('D:/work/shop/src/a.ts')
    expect(slashed('\\\\server\\share\\a.ts')).toBe('//server/share/a.ts')
    expect(slashed('/work/odd\\name.ts')).toBe('/work/odd\\name.ts')
    expect(inside(slashed('D:\\work\\shop'), slashed('D:\\work\\shop\\src\\a.ts'))).toBe(true)
    expect(inside(slashed('D:\\work\\shop'), slashed('D:\\work\\shopping\\a.ts'))).toBe(false)
    expect(dirname('/work/a.ts')).toBe('/work')
    // The top is its own parent, so a walk up ends there.
    for (const [path, up] of [['D:/work', 'D:/'], ['D:/', 'D:/'], ['//server/share/a', '//server/share'], ['//server/share', '//server/share'], ['/work', '/'], ['/', '/']] as const) expect(dirname(path)).toBe(up)
  })

  test('git status marks files and their folders, from a subfolder of the repository too', () => {
    const out = ['## main...origin/main [ahead 2, behind 1]', ' M app/src/a.ts', '?? app/new/', 'R  app/b.ts', 'app/old.ts', ' D app/src/gone.ts', '!! app/dist/', ' M other/x.ts', ''].join('\0')
    const s = parseStatus(out, '/r/app', 'app/')
    expect(s.branch).toEqual({ head: 'main', hasUpstream: true, ahead: 2, behind: 1 })
    expect(s.marks.get('/r/app/src/a.ts')).toBe('M')
    expect(s.marks.get('/r/app/src')).toBe('D')
    expect(s.marks.get('/r/app/b.ts')).toBe('R')
    expect(s.untrackedDirs.has('/r/app/new')).toBe(true)
    expect(s.ignored.has('/r/app/dist')).toBe(true)
    expect(s.counts).toEqual({ added: 1, modified: 2, deleted: 1 })
    const l = parseLines('3\t1\tapp/src/a.ts\0-\t-\tapp/src/i.png\x002\t0\t\0app/old.ts\0app/b.ts\0', '/r/app', 'app/')
    expect(l.get('/r/app/src')).toEqual([3, 1])
    expect(l.get('/r/app/b.ts')).toEqual([2, 0])
  })

  test('the tree opens the way to a file and closes it again, never what the person opened', () => {
    const at = 1_000
    const mine = { ...FIRST_VIEW, expanded: ['/r/a'] }
    const v = reveal(mine, '/r', ['/r/a/b/c/x.ts'], at)
    expect(v.expanded).toEqual(['/r/a', '/r/a/b/c', '/r/a/b'])
    expect(settle(v, at + 9_000)).toBe(v)
    const later = settle(v, at + 10_000)
    expect(later.expanded).toEqual(['/r/a'])
    expect(later.focus).toBe(null)
    // Pressing something in there makes its folders the person's.
    expect(settle(claim(v, '/r/a/b/y.ts'), at + 10_000).expanded).toEqual(['/r/a', '/r/a/b'])
    // Outside the tree, in a dependency, or with following off: nothing moves.
    expect(reveal(mine, '/r', ['/q/x.ts', '/r/node_modules/p/x.js'], at)).toBe(mine)
    const off = { ...mine, isLive: false }
    expect(reveal(off, '/r', ['/r/a/b/x.ts'], at)).toBe(off)
  })

  test('the rows in sight move to the file being followed', () => {
    const rows = Array.from({ length: 40 }, (_, i) => ({ node: { path: `/r/f${i}`, name: `f${i}`, kind: 'file' as const, size: 0, mtime: 0, git: null, isIgnored: false, lines: null }, depth: 0, isOpen: false }))
    const from = (path: string | null) => windowOf(rows, { ...FIRST_VIEW, focus: path ? { path, at: 0 } : null }).from
    expect([from(null), from('/r/f14'), from('/r/f20'), from('/r/f39'), from('/r/gone')]).toEqual([0, 0, 13, 25, 0])
    const heat = [{ path: '/r/f20', kind: 'write' as const, at: 0 }]
    expect(litRows(windowOf(rows, { ...FIRST_VIEW, focus: { path: '/r/f20', at: 0 } }).shown, heat, 1).size).toBe(1)
  })

  test('changed files, commits and icons are told apart', () => {
    expect(changedPaths(' M app/a.ts\0?? app/new/b.ts\0R  app/c.ts\0app/old.ts\0 D app/gone.ts\0 M other/x\0', '/r/app', 'app/')).toEqual(['/r/app/a.ts', '/r/app/new/b.ts', '/r/app/c.ts'])
    expect(['git commit -m x', 'git -C /a commit', 'git log', 'echo x | commit'].map(isCommit)).toEqual([true, true, false, false])
    expect([materialOf('a.test.ts'), materialOf('Cargo.toml'), materialOf('constructor'), materialOf('x.toString')]).toEqual(['test-ts', 'rust', undefined, undefined])
  })

  test('rows follow the open folders, and a file folded away lights its folder', () => {
    const n = (path: string, kind: 'dir' | 'file'): FileNode => ({ path, name: path.split('/').at(-1)!, kind, size: 0, mtime: 0, git: null, isIgnored: false, lines: null })
    const files = { root: '/r', isHome: true, branch: null, counts: { added: 0, modified: 0, deleted: 0 }, dirs: { '/r': [n('/r/.x', 'dir'), n('/r/a', 'dir'), n('/r/z.ts', 'file')], '/r/a': [n('/r/a/b.ts', 'file')] } }
    const names = (view: object) => rowsOf(files, { ...FIRST_VIEW, ...view }, []).map(r => r.node.name)
    expect(names({})).toEqual(['.x', 'a', 'z.ts'])
    expect(names({ expanded: ['/r/a'], showHidden: false })).toEqual(['a', 'b.ts', 'z.ts'])
    expect(openDirs('/r', ['/r/a', '/r/c/d', '/q'])).toEqual(['/r/a'])
    const heat = [{ path: '/r/a/b.ts', kind: 'write' as const, at: 0 }]
    expect([...litRows(rowsOf(files, FIRST_VIEW, []), heat, 1_000)]).toEqual([['/r/a', 'write']])
    expect(litRows(rowsOf(files, FIRST_VIEW, []), heat, 60_000).size).toBe(0)
    // Only what was touched, with the folders above, which stand open until folded by hand.
    const only = (view: object) => rowsOf(files, { ...FIRST_VIEW, isTouchedOnly: true, ...view }, ['/r/a/b.ts']).map(r => r.node.name)
    expect(only({})).toEqual(['a', 'b.ts'])
    expect(only({ folded: ['/r/a'] })).toEqual(['a'])
    expect([sizeText(642), sizeText(4_800), sizeText(115_000_000)]).toEqual(['642 B', '4.7 KB', '110 MB'])
  })
})

describe('test results', () => {
  test('a command that runs tests names its runner, or none', () => {
    const of = (c: string) => testCommand(c)
    expect(['npx vitest run', 'uv run pytest -q', 'cargo +nightly test', 'claude plugin test .', 'go test ./...', 'bun test'].map(of)).toEqual(['vitest', 'pytest', 'cargo', 'claude', 'go', 'bun'])
    expect(['cd app && pnpm test', 'npm run test -- --ci', 'make test'].map(of)).toEqual([null, null, null])
    expect(['git status', 'pnpm build'].map(of)).toEqual([undefined, undefined])
  })

  test('every runner: counts, names, files and messages', () => {
    const read = (key: keyof typeof outputs, hint: Parameters<typeof parseTests>[1] = null) => {
      const r = parseTests(outputs[key], hint)!
      return [r.runner, r.passed, r.failed, r.skipped, ...r.failures.map(f => `${f.file} | ${f.name} | ${f.message}`)]
    }
    expect(read('vitest')).toEqual(['vitest', 1, 3, 1,
      'broken.test.ts | broken.test.ts did not load | Error: Failed to load url ./missing (resolved id: ./missing) in /home/dev/cart/vitest/broken.test.ts. Does the file exist?',
      'cart.test.ts | cart > applies discount | AssertionError: expected 13.5 to be 14 // Object.is equality',
      'cart.test.ts | rounds tax | AssertionError: expected 3 to be 2 // Object.is equality'])
    expect(read('jest').slice(0, 5)).toEqual(['jest', 1, 2, 1, './cart.test.js | cart > applies discount | expect(received).toBe(expected) // Object.is equality'])
    expect(read('cargo')).toEqual(['cargo', 1, 2, 1, 'src\\lib.rs | tests::applies_discount | assertion `left == right` failed', 'src\\lib.rs | tests::rounds_tax | rounding is off'])
    expect(read('go')).toEqual(['go', 1, 1, 0, 'cart_test.go | TestDiscount/ten_percent | total = 13, want 14'])
    expect(read('goVerbose').slice(2)).toEqual([1, 1, 'cart_test.go | TestDiscount/ten_percent | total = 13, want 14'])
    expect(read('bun')).toEqual(['bun', 1, 2, 1, 'cart.test.ts | cart > applies discount | error: expect(received).toBe(expected)', 'cart.test.ts | rounds tax | error: expect(received).toBe(expected)'])
    expect(read('deno').slice(0, 5)).toEqual(['deno', 1, 2, 1, './cart_test.ts | applies discount | AssertionError: Values are not equal.'])
    // Alike bun, but with the error below the name.
    expect(read('claude', 'claude')).toEqual(['claude', 31, 1, 0, 'hooks/register.test.tsx | rules > a limit that runs out before it resets warns; one that lasts shows its reset | AssertionError: expect(received).toBe()'])
  })

  test('pytest: names with spaces, errors in fixtures, whole messages, short tracebacks', () => {
    const f = 'tests/test_cart.py'
    const names = ['test_discount', 'test_deep', 'test_param[two words]', 'test_param[a - b]', 'TestTax > test_round', 'test_setup']
    for (const key of ['pytest', 'pytestShort', 'pytestBare'] as const) {
      const r = parseTests(outputs[key], 'pytest')!
      expect([r.passed, r.failed]).toEqual([1, 6])
      expect(r.failures.map(x => x.name)).toEqual(names)
      expect(r.failures.every(x => x.file === f && x.message !== '')).toBe(true)
    }
    const whole = parseTests(outputs.pytest, 'pytest')!.failures
    expect(whole[2]!.message).toBe("AssertionError: assert 'two words' == 'x'")
    expect(whole[1]!.detail[0]).toContain('raise ValueError')
    expect(whole[5]!.message).toBe('RuntimeError: no database')
    expect(parseTests(outputs.pytestBare, 'pytest')!.failures[2]!.message).toBe("AssertionError: assert 'tw...")
    const broken = parseTests(outputs.pytestBroken, 'pytest')!
    expect([broken.passed, broken.failed, broken.failures[0]!.name, broken.failures[0]!.message]).toEqual([0, 1, 'tests/test_bad.py did not load', "ModuleNotFoundError: No module named 'nope'"])
    // Several runs in one command add up; a long run writes its time twice.
    expect(parseTests('6 failed, 216 passed in 78.20s (0:01:18)\n5 passed in 0.10s', 'pytest')).toMatchObject({ passed: 221, failed: 6, ms: 78_300 })
  })

  test('no summary is no run; colors and workspace prefixes do not matter', () => {
    expect(parseTests('error: could not compile `cart`', 'cargo')).toBeNull()
    expect(parseTests('', null)).toBeNull()
    expect(parseTests(outputs.vitest.split('\n').map(l => `@app/web:test: ${l}`).join('\n'), null)?.failed).toBe(3)
    const long = Array.from({ length: 300 }, (_, i) => `FAILED a.py::t${i} - no`).join('\n')
    const r = parseTests(`${long}\n300 failed in 1.00s`, 'pytest')!
    expect([r.failed, r.failures.length]).toEqual([300, 100])
  })
})

// The path without its drive; on Linux the engine takes `C:\` for a name in its own folder.
const posix = (e: unknown) => (e as { path: string }).path.replace(/\\/g, '/').replace(/^.*(?<![A-Za-z])[A-Za-z]:(?=\/)|^[A-Za-z]:(?=\/)/, '')
// A disk of text files that may grow, at their paths without the drive.
function fakeDisk(on: On, files: Record<string, string>): string[] {
  const asked: string[] = []
  const at = (e: unknown) => {
    asked.push(posix(e))
    return posix(e)
  }
  on('fs.stat', (_, e) => {
    const text = files[at(e)]
    if (text === undefined) throw new Error('ENOENT')
    return { value: { kind: 'file', size: text.length, mtimeMs: T0, isLink: false } } as never
  })
  on('fs.read', (_, e) => {
    const { offset = 0, length } = e as { offset?: number; length?: number }
    return { value: files[at(e)]!.slice(offset, length === undefined ? undefined : offset + length) } as never
  })
  on('fs.list', (_, e) => {
    const dir = `${at(e)}/`
    const under = Object.keys(files).filter(p => p.startsWith(dir)).map(p => p.slice(dir.length))
    const names = [...new Set(under.map(p => p.split('/')[0]!))]
    return { value: names.map(name => ({ name, kind: under.includes(name) ? 'file' : 'dir', size: files[dir + name]?.length ?? 0, mtimeMs: T0, isLink: false })) } as never
  })
  return asked
}
const USAGE = {
  startedAt: T0,
  context: { tokens: 310_000, window: 1_000_000, percent: 31 },
  rateLimits: [{ kind: 'five_hour', percentUsed: 80, resetsAt: new Date(T0 + 2.5 * H).toISOString() }],
  cost: { usd: 1.5 },
}

type On = Parameters<TestBody>[1]
type Api = Parameters<TestBody>[0]

async function begin($: Api, on: On, stdoutOf: (argv: string[]) => string = () => '', kept: Record<string, unknown> = {}) {
  on('store.get', (_, e) => ({ value: kept[e.key] }) as never)
  on('store.set', (_, e) => {
    kept[e.key] = e.value
    return { value: undefined } as never
  })
  const time = mock.clock(on, { now: T0 })
  on('command.register', () => ({ value: { command: 'cockpit' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.usage', () => ({ value: USAGE }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('process.run', (_, e) => ({ value: { exitCode: 0, stdout: stdoutOf([...(e as { argv: string[] }).argv]), stderr: '' } }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  return time
}

for (const surface of ['desktop', 'terminal', 'vscode', 'mobile'] as const) {
  test(`shows limits, tasks, an agent and a background command: ${surface}`, async ($, on) => {
    on('agent.spawn', () => ({ model: 'claude-sonnet-5-6', agentId: 'ag1' }))
    on('tool.call', (_, e) => (e.tool === 'Bash' ? { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: '/t/b1.output' } } : { result: {} }) as never)
    await begin($, on)
    await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'Read', activeForm: 'Reading it all', status: 'in_progress' }, { content: 'Test', activeForm: 'Testing', status: 'pending' }] } as never)
    await $.agent.spawn({ tool_use_id: 'x', prompt: 'p', description: 'Map hooks', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6' } as never)
    await $.tool.call({ tool: 'Bash', command: 'npm run dev', description: 'Local server', run_in_background: true } as never)

    const ui = await $.ui.mount({ ...pane('dock'), surface })
    expect(await ui.find({ type: 'Text', text: /Working/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /31%/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /out in ~38m/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Reading it all/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Map hooks/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Local server/ })).toBeTruthy()
    // Cost is off by default.
    expect(await ui.find({ type: 'Text', text: /~\$/ })).toBeFalsy()
    // The agent has a line under its task and the detail in Agents.
    expect(await ui.find({ type: 'Text', text: /^1 working$/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Sonnet 5.6/ })).toBeTruthy()
    await ui.unmount()

    const small = await $.ui.mount({ ...pane('widget'), surface })
    expect(await small.find({ type: 'Text', text: /Context/ })).toBeTruthy()
    await small.unmount()
  })
}

test('a command that ended unannounced is found by the probe, and its result corrects it', async ($, on) => {
  let open = '/t/b1.output\n'
  on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: '/t/b1.output' } }) as never)
  const time = await begin($, on, () => open)
  await $.tool.call({ tool: 'Bash', command: 'sleep 9', description: 'Wait' } as never)
  await time.advance(12_000)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Background/ })).toBeTruthy()
  open = ''
  await time.advance(12_000)
  // It ended, but nobody said whether it worked: neutral, one press away, never a ✓.
  expect(await ui.find({ type: 'Text', text: /Done · 1 · 1 without a result/ })).toBeTruthy()
  await ui.press({ key: 'jobs-done' } as never)
  expect(await ui.find({ type: 'Text', text: /Wait · ended, check the result/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /^\? $/ })).toBeTruthy()
  // A result that comes later corrects it.
  await $.prompt.submit({ text: '<task-notification><task-id>b1</task-id><status>failed</status><summary>failed (exit code 1)</summary></task-notification>', origin: { kind: 'task-notification' } } as never)
  expect(await ui.find({ type: 'Text', text: /Wait · exit 1/ })).toBeTruthy()
  await ui.unmount()
})

for (const surface of ['desktop', 'terminal'] as const) {
  test(`an agent's command shows under its name and ends with the result its transcript recorded: ${surface}`, async ($, on) => {
    const open = new Set(['b1', 'b2', 'b3'])
    const files = { '/p/s1.jsonl': '', '/p/s1/subagents/deep/agent-ag1.jsonl': 'x\n' }
    const asked = fakeDisk(on, files)
    let last = 0
    on('session.info', () => ({ value: { transcriptPath: '/p/s1.jsonl' } }) as never)
    on('agent.spawn', () => ({ model: 'claude-sonnet-5-6', agentId: 'ag1' }))
    on('tool.call', () => {
      last += 1
      return { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: `b${last}`, backgroundOutputPath: `/t/b${last}.output` } } as never
    })
    const time = await begin($, on, argv => {
      if (argv[2]?.includes('/proc/self/fd')) return [...open].map(id => `/t/${id}.output\n`).join('')
      return ''
    })
    const write = (id: string, status: string, code: number, at: number) => {
      files['/p/s1/subagents/deep/agent-ag1.jsonl'] += JSON.stringify({ type: 'attachment', timestamp: new Date(at).toISOString(), attachment: { prompt: `<task-notification><task-id>${id}</task-id><status>${status}</status><summary>"x" ${status} (exit code ${code})</summary></task-notification>` } }) + '\n'
    }
    await $.agent.spawn({ tool_use_id: 'x', prompt: 'p', description: 'Study', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'claude-opus-5-6' } as never)
    for (const name of ['Good run', 'Bad run', 'Left behind']) await $.tool.call({ tool: 'Bash', command: 'x', description: name, run_in_background: true, agentId: 'ag1' } as never)
    const ui = await $.ui.mount({ ...pane('dock'), surface })
    const shows = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))
    expect(await shows(/^3 running$/)).toBe(true)
    if (surface === 'desktop') expect(await ui.find({ type: 'Svg', props: { alt: 'Running' } } as never)).toBeTruthy()

    // The command is over by its record, but what it left behind still runs.
    write('b3', 'completed', 0, T0 + 1_000)
    await time.advance(12_000)
    expect(await shows(/^3 running$/)).toBe(true)

    open.delete('b1')
    open.delete('b2')
    write('b1', 'completed', 0, T0 + 12_000)
    write('b2', 'failed', 2, T0 + 12_000)
    await time.advance(6_000)
    // An agent's commands are looked for in its own transcript alone.
    expect(asked).not.toContain('/p/s1.jsonl')
    expect(await shows(/^1 running · 1 done$/)).toBe(true)
    // The failure stays in sight; the rest is a press away.
    expect(await shows(/Bad run · exit 2/)).toBe(true)
    expect(await shows(/Good run/)).toBe(false)
    await ui.press({ key: 'jobs-done' } as never)
    expect(await shows(/Good run/)).toBe(true)
    expect(await shows(/without a result/)).toBe(false)

    // The end of what was left behind is not in the record.
    await time.advance(30_000)
    open.delete('b3')
    await time.advance(6_000)
    expect(await shows(/1 without a result/)).toBe(true)
    await ui.unmount()
  })
}

test('on Windows a command ends by its record, at its time, whatever a Git shell answers', async ($, on) => {
  const files = { '/p/s1.jsonl': 'x\n' }
  fakeDisk(on, files)
  on('session.info', () => ({ value: { transcriptPath: 'C:\\p\\s1.jsonl' } }) as never)
  on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: 'C:\\t\\b1.output' } }) as never)
  // Its /proc lists only its own processes, so no output looks open.
  const time = await begin($, on)
  await $.tool.call({ tool: 'PowerShell', command: 'Start-Sleep 20', description: 'Wait', run_in_background: true } as never)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  const shows = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))
  await time.advance(18_000)
  expect(await shows(/^1 running$/)).toBe(true)
  const line = JSON.stringify({ type: 'queue-operation', timestamp: new Date(T0 + 20_000).toISOString(), content: '<task-notification><task-id>b1</task-id><status>failed</status><summary>"x" failed (exit code 3)</summary></task-notification>' })
  // A line still being written waits for its end.
  files['/p/s1.jsonl'] += line.slice(0, 90)
  await time.advance(10_000)
  expect(await shows(/^1 running$/)).toBe(true)
  files['/p/s1.jsonl'] += `${line.slice(90)}\n`
  await time.advance(10_000)
  expect(await shows(/Wait · exit 3/)).toBe(true)
  expect(await shows(/^0:20$/)).toBe(true)
  await ui.unmount()
})

for (const home of ['/home/x', 'C:\\Users\\x']) {
  test(`a Codex run is read from its records, with no shell: ${home}`, async ($, on) => {
    const base = home.replace(/^C:/, '').replace(/\\/g, '/')
    const job = { id: 'j1', kindLabel: 'review', status: 'running', phase: 'reviewing', createdAt: new Date(T0).toISOString(), threadId: '01a2-b3' }
    const jobPath = `${base}/.claude/plugins/data/codex-openai-codex/state/shop-1/jobs/j1.json`
    const files: Record<string, string> = {
      [jobPath]: JSON.stringify(job),
      [`${base}/.codex/sessions/2026/12/22/rollout-1-01a2-b3.jsonl`]:
        '{"payload":{"model":"gpt-6.1-sol"}}\n{"total_token_usage":{"input_tokens":50000,"cached_input_tokens":20000,"output_tokens":8000}}\n',
    }
    fakeDisk(on, files)
    const ran: string[][] = []
    on('env.get', (_, e) => ({ value: (e as { name: string }).name === (home.startsWith('C') ? 'USERPROFILE' : 'HOME') ? home : undefined }) as never)
    on('tool.call', () => ({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1' } }) as never)
    const time = await begin($, on, argv => {
      ran.push(argv)
      return ''
    })
    await $.tool.call({ tool: home.startsWith('C') ? 'PowerShell' : 'Bash', command: `node "${home}/codex-companion.mjs" review`, description: 'Review', run_in_background: true } as never)
    await time.advance(4_000)
    const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
    const shows = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))
    expect(await shows(/Reviewing/)).toBe(true)
    expect(await shows(/gpt-6\.1-sol · 38k/)).toBe(true)
    files[jobPath] = JSON.stringify({ ...job, status: 'completed', completedAt: new Date(T0 + 5_000).toISOString() })
    await time.advance(4_000)
    expect(await shows(/^1 working$/)).toBe(false)
    expect(ran.some(a => a[0] === 'sh')).toBe(false)
    await ui.unmount()
  })
}

test('a permission request shows while it waits and goes when the call runs', async ($, on) => {
  on('tool.check', () => ({ decision: 'ask' }))
  on('tool.call', () => ({ result: {} }) as never)
  const time = await begin($, on)
  await $.tool.check({ tool: 'Bash', input: { command: 'rm x', description: 'Delete x' }, tool_use_id: 'u1' } as never)
  await time.advance(3_000)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Waiting for you/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Delete x/ })).toBeTruthy()
  await $.tool.call({ tool: 'Bash', command: 'rm x', description: 'Delete x', tool_use_id: 'u1' } as never)
  expect(await ui.find({ type: 'Text', text: /Waiting for you/ })).toBeFalsy()
  await ui.unmount()
})

for (const surface of ['desktop', 'terminal'] as const) {
  test(`the task list is always in sight: ${surface}`, async ($, on) => {
    on('tool.call', () => ({ result: {} }) as never)
    await begin($, on)
    for (const placement of ['dock', 'widget'] as const) {
      const ui = await $.ui.mount({ ...pane(placement), surface })
      expect(await ui.find({ type: 'Text', text: /^Tasks$/ })).toBeTruthy()
      await ui.unmount()
    }
    const ui = await $.ui.mount({ ...pane('dock'), surface })
    expect(await ui.find({ type: 'Text', text: /No task list yet/ })).toBeTruthy()
    // With no list, the card follows the actions.
    await $.tool.call({ tool: 'Read', file_path: '/x/guide.md' } as never)
    expect(await ui.find({ type: 'Text', text: /Reading guide.md/ })).toBeTruthy()
    // A list comes in at once, advances, and stays after its end and the next request.
    const todos = (a: string, b: string) => [{ content: 'One', status: a }, { content: 'Two', status: b }]
    await $.tool.call({ tool: 'TodoWrite', todos: todos('in_progress', 'pending') } as never)
    expect(await ui.find({ type: 'Text', text: /^0 of 2$/ })).toBeTruthy()
    await $.tool.call({ tool: 'TodoWrite', todos: todos('completed', 'in_progress') } as never)
    expect(await ui.find({ type: 'Text', text: /^1 of 2$/ })).toBeTruthy()
    await $.tool.call({ tool: 'TodoWrite', todos: todos('completed', 'completed') } as never)
    await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
    await $.prompt.submit({ text: 'another', origin: { kind: 'composer' } } as never)
    await $.turn.start({ text: 'another', turnId: 't2' })
    expect(await ui.find({ type: 'Text', text: /^2 of 2$/ })).toBeTruthy()
    // Once another list takes its place, it is in Task history.
    expect(await ui.find({ key: 'fold-task-history' })).toBeFalsy()
    await $.tool.call({ tool: 'TodoWrite', todos: todos('in_progress', 'pending') } as never)
    await ui.press({ key: 'fold-task-history' })
    expect(await ui.find({ type: 'Text', text: /Two · 2\/2 tasks/ })).toBeTruthy()
    expect(await ui.find({ key: 'fold-agent-history' })).toBeFalsy()
    await ui.unmount()
  })
}

for (const surface of ['desktop', 'terminal'] as const) {
  test(`the Files card shows 15 rows, more on demand, and opens folders: ${surface}`, async ($, on) => {
    const file = (name: string, kind: 'file' | 'dir' = 'file') => ({ name, kind, size: 2_048, mtimeMs: T0, isLink: false })
    const ran: string[][] = []
    on('session.root', () => ({ value: '/work/shop' }) as never)
    on('fs.list', (_, e) => ({ value: posix(e) === '/work/shop' ? [file('src', 'dir'), ...Array.from({ length: 19 }, (_, i) => file(`f${i + 1}.ts`))] : [{ ...file('inner.ts'), size: 40_960 }] }) as never)
    on('tool.call', () => ({ result: {} }) as never)
    const time = await begin($, on, argv => {
      ran.push(argv)
      return argv.includes('status') ? '## main\0 M f2.ts\0' : ''
    })
    await time.advance(1_000)
    const ui = await $.ui.mount({ ...pane('dock'), surface })
    const has = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
    expect(await has(/^shop$/)).toBe(true)
    expect(await has(/^M:1 $/)).toBe(true)
    expect(await has(/^15 of 20$/)).toBe(true)
    expect(await has(/^40 KB$/)).toBe(true)
    expect(await ui.find({ key: 'open:/work/shop/f15.ts' })).toBeFalsy()
    await ui.press({ key: 'files-more' })
    expect(await ui.find({ key: 'open:/work/shop/f15.ts' })).toBeTruthy()
    await ui.press({ key: 'files-less' })
    await ui.press({ key: 'open:/work/shop/src' })
    expect(await ui.find({ key: 'open:/work/shop/src/inner.ts' })).toBeTruthy()
    await ui.press({ key: 'files-fold' })
    expect(await ui.find({ key: 'open:/work/shop/src/inner.ts' })).toBeFalsy()
    // One press on a file selects it; only a second one opens it.
    const opened = () => ran.some(a => a.join(' ').includes('xdg-open'))
    await ui.press({ key: 'open:/work/shop/f1.ts' })
    expect(opened()).toBe(false)
    await ui.press({ key: 'open:/work/shop/f1.ts' })
    expect(opened()).toBe(true)
    await ui.press({ key: 'files-up' })
    expect(await has(/^work$/)).toBe(true)
    await ui.press({ key: 'files-home' })
    expect(await has(/^shop$/)).toBe(true)
    await ui.unmount()
  })
}

test('a card folds; Tasks does not', async ($, on) => {
  await begin($, on)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^31%$/ })).toBeTruthy()
  await ui.press({ key: 'fold-levels' })
  expect(await ui.find({ type: 'Text', text: /^31%$/ })).toBeFalsy()
  expect(await ui.find({ key: 'fold-tasks' })).toBeFalsy()
  await ui.unmount()
})

test('the demo plays and gives the real session back', async ($, on) => {
  const time = await begin($, on)
  await $.command.run({ command: 'cockpit', args: 'demo' } as never)
  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...pane('dock'), surface })
    expect(await ui.find({ type: 'Text', text: /Demo · sample data/ })).toBeTruthy()
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  await time.advance(50_000)
  expect(await ui.find({ type: 'Text', text: /Waiting for you/ })).toBeTruthy()
  await time.advance(30_000)
  expect(await ui.find({ type: 'Text', text: /Demo · / })).toBeFalsy()
  await ui.unmount()
  // Held, it stands still past its end, until stopped.
  await $.command.run({ command: 'cockpit', args: 'demo 38' } as never)
  const held = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  await time.advance(90_000)
  expect(await held.find({ type: 'Text', text: /^7 failed · 57 passed$/ })).toBeTruthy()
  await $.command.run({ command: 'cockpit', args: 'stop' } as never)
  expect(await held.find({ type: 'Text', text: /Demo · / })).toBeFalsy()
  await held.unmount()
  const last = demoView(70_000, T0)
  expect(last.plans[0]!.steps.every(s => s.status === 'completed')).toBe(true)
})

test('agents of this round stay in Agents; a new request moves them to Agent history, a notice does not', async ($, on) => {
  let n = 0
  on('agent.spawn', () => ({ model: 'claude-sonnet-5-6', agentId: `ag${++n}` }))
  const time = await begin($, on)
  const spawn = async (title: string) => {
    await $.agent.spawn({ tool_use_id: title, prompt: 'p', description: title, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm' } as never)
    await time.advance(2_000)
  }
  const end = (id: string) => $.turn.complete({ turnId: id, agentId: id, answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
  for (let i = 1; i <= 7; i++) {
    await spawn(`Job ${i}`)
    await end(`ag${i}`)
  }
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^7 done$/ })).toBeTruthy()
  expect(await ui.find({ key: 'fold-agent-history' })).toBeFalsy()

  await time.advance(1_000)
  await $.prompt.submit({ text: 'notice', origin: { kind: 'task-notification' } } as never)
  await $.turn.start({ text: 'notice', turnId: 't2' })
  expect(await ui.find({ type: 'Text', text: /^7 done$/ })).toBeTruthy()

  await $.prompt.submit({ text: 'next', origin: { kind: 'composer' } } as never)
  expect(await ui.find({ key: 'fold-agents' })).toBeFalsy()
  await ui.press({ key: 'fold-agent-history' })
  expect(await ui.find({ type: 'Text', text: /Job 7/ })).toBeTruthy()
  expect(await ui.find({ type: 'Text', text: /Job 1/ })).toBeFalsy()
  await ui.press({ key: 'agents-all' })
  expect(await ui.find({ type: 'Text', text: /Job 1/ })).toBeTruthy()

  await spawn('Job 8')
  expect(await ui.find({ type: 'Text', text: /^1 working$/ })).toBeTruthy()
  await ui.unmount()
})

for (const kind of ['desktop', 'terminal', 'question'] as const) {
  test(`the band shows the current task, the tokens of each kind and the limits: ${kind}`, async ($, on) => {
    on('agent.spawn', () => ({ model: 'claude-sonnet-5-6', agentId: 'ag1' }))
    on('tool.call', () => ({ result: {} }) as never)
    const time = await begin($, on)
    await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'One', status: 'completed' }, { content: 'Two', status: 'in_progress' }] } as never)
    await $.agent.spawn({ tool_use_id: 'x', prompt: 'p', description: 'Map hooks', subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm' } as never)
    const ui = await $.ui.mount({
      plugin: 'laterallus-cockpit',
      component: 'AbovePrompt',
      props: { hasSurvey: kind === 'question', isWorking: true, maxRows: 12, bodyColumns: 90, scroll: { offset: 0, bodyRows: 11 }, view: {} },
      surface: kind === 'terminal' ? 'terminal' : 'desktop',
    } as never)
    const has = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
    expect(await has(/· Two/)).toBe(true)
    expect(await has(/1 of 2/)).toBe(true)
    // Nothing spent reads as zero, and the agents' own rows are the pane's.
    expect(await has(/0 tokens$/)).toBe(true)
    expect(await has(/80%$/)).toBe(true)
    expect(await has(/Map hooks/)).toBe(false)
    expect(await has(/\d \/ \d \/ \d/)).toBe(false)
    // A finished list leaves the band with the next request.
    await $.tool.call({ tool: 'TodoWrite', todos: [{ content: 'One', status: 'completed' }, { content: 'Two', status: 'completed' }] } as never)
    expect(await has(/✓ Done/)).toBe(true)
    await time.advance(1_000)
    await $.prompt.submit({ text: 'next', origin: { kind: 'composer' } } as never)
    expect(await has(/· Two/)).toBe(false)
    expect(await has(/80%$/)).toBe(true)
    await ui.unmount()
  })
}

test('the Files card follows Claude: an edit, a command, a commit, another repository', async ($, on) => {
  const node = (name: string, kind: 'file' | 'dir' = 'file') => ({ name, kind, size: 1, mtimeMs: T0, isLink: false })
  const disk: Record<string, ReturnType<typeof node>[]> = {
    '/work/shop': [node('src', 'dir'), ...Array.from({ length: 19 }, (_, i) => node(`f${i + 1}.ts`))],
    '/work/shop/src': [node('deep', 'dir')],
    '/work/shop/src/deep': [node('a.ts')],
    '/work/api': [node('main.go')],
  }
  let status = ''
  const kept: Record<string, unknown> = { files: { showHidden: false, column: 'size', isLive: true } }
  on('session.root', () => ({ value: '/work/shop' }) as never)
  on('fs.list', (_, e) => ({ value: disk[posix(e)] ?? [] }) as never)
  // Only f18 changed after the command began.
  on('fs.stat', (_, e) => ({ value: { kind: 'file', size: 1, mtimeMs: (e as { path: string }).path.endsWith('f18.ts') ? T0 + 3_600_000 : 0 } }) as never)
  on('tool.call', () => ({ result: {} }) as never)
  const time = await begin($, on, argv => {
    const a = argv.join(' ')
    if (a.includes('--show-toplevel')) return '/work/api\n'
    if (a.includes('--untracked-files=all')) return status
    if (a.includes('status')) return '## main\0'
    if (a.includes('log -1')) return `${T0 / 1_000 + 3_600}\n`
    if (a.includes('diff-tree')) return 'src/deep/a.ts\0'
    return ''
  }, kept)
  await time.advance(1_000)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  const shows = async (key: string) => (await ui.find({ key })) !== undefined
  const has = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

  // An edit opens the way to the file, whose name gleams, and it closes by itself.
  await $.tool.call({ tool: 'Edit', file_path: '/work/shop/src/deep/a.ts', old_string: 'a', new_string: 'b' } as never)
  await time.advance(100)
  expect(await shows('gleam:/work/shop/src/deep/a.ts')).toBe(true)
  await time.advance(12_000)
  expect(await shows('open:/work/shop/src/deep/a.ts')).toBe(false)

  // A command's file, past the first 15 rows.
  status = ' M f2.ts\0 M f18.ts\0'
  await $.tool.call({ tool: 'Bash', command: 'sed -i s/a/b/ f18.ts' } as never)
  await time.advance(100)
  expect(await shows('gleam:/work/shop/f18.ts')).toBe(true)
  expect(await shows('gleam:/work/shop/f2.ts')).toBe(false)
  await time.advance(12_000)
  expect(await shows('open:/work/shop/f18.ts')).toBe(false)

  // A commit lights what it took.
  status = ''
  await $.tool.call({ tool: 'Bash', command: 'git commit -m x' } as never)
  await time.advance(100)
  expect(await shows('gleam:/work/shop/src/deep/a.ts')).toBe(true)

  // Only what was touched; a press on a gleaming name selects it.
  await ui.press({ key: 'files-touched' })
  expect(await shows('open:/work/shop/f18.ts')).toBe(true)
  expect(await shows('open:/work/shop/f2.ts')).toBe(false)
  await ui.post({ open: '/work/shop/src/deep/a.ts' }, { in: 'gleam:/work/shop/src/deep/a.ts' })
  await ui.press({ key: 'files-touched' })
  expect(await shows('open:/work/shop/f2.ts')).toBe(true)

  // The second write in a row elsewhere takes the tree there; the home button brings it back.
  const away = () => $.tool.call({ tool: 'Write', file_path: '/work/api/main.go', content: '' } as never)
  await away()
  await time.advance(100)
  expect(await has(/^shop$/)).toBe(true)
  await away()
  await time.advance(100)
  expect(await has(/^api$/)).toBe(true)
  await ui.press({ key: 'files-home' })
  expect(await has(/^shop$/)).toBe(true)

  // The buttons' choices are kept for the next session.
  await ui.press({ key: 'files-column' })
  expect(kept.files).toEqual({ showHidden: false, column: 'age', isLive: true })
  await ui.unmount()
})

test('a folder that never answers gives way to the next ones', async ($, on) => {
  const dir = (name: string) => ({ name, kind: 'dir', size: 0, mtimeMs: T0, isLink: false })
  on('session.root', () => ({ value: '/work/shop' }) as never)
  on('fs.list', (_, e) => {
    if (posix(e).endsWith('/lost')) return new Promise(() => {}) as never
    return { value: posix(e) === '/work/shop' ? [dir('lost'), dir('src')] : [{ ...dir('a.ts'), kind: 'file', size: 40_960 }] } as never
  })
  const time = await begin($, on)
  await time.advance(1_000)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /^40 KB$/ })).toBeFalsy()
  await time.advance(25_000)
  expect(await ui.find({ type: 'Text', text: /^40 KB$/ })).toBeTruthy()
  await ui.unmount()
})

test('on Windows the Files card follows an edit and another repository, and shows a file in Explorer', async ($, on) => {
  const node = (name: string, kind: 'file' | 'dir' = 'file') => ({ name, kind, size: 1, mtimeMs: T0, isLink: false })
  const disk: Record<string, ReturnType<typeof node>[]> = {
    'D:/work/shop': [node('src', 'dir'), node('b.ts')],
    'D:/work/shop/src': [node('deep', 'dir')],
    'D:/work/shop/src/deep': [node('a.ts')],
    'D:/work/api': [node('main.go')],
  }
  const ran: string[][] = []
  // As Windows gives it, the drive's letter in either case.
  on('session.root', () => ({ value: 'd:\\work\\shop' }) as never)
  // The engine makes the path its own system's.
  on('fs.list', (_, e) => ({ value: disk[(e as { path: string }).path.replace(/\\/g, '/').replace(/^.*(?=D:\/)/, '')] ?? [] }) as never)
  on('tool.call', () => ({ result: {} }) as never)
  const time = await begin($, on, argv => {
    ran.push(argv)
    return argv.includes('--show-toplevel') ? 'D:/work/api\n' : argv.includes('status') ? '## main\0 M src/deep/a.ts\0' : ''
  })
  await time.advance(1_000)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  const shows = async (key: string) => (await ui.find({ key })) !== undefined
  const has = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
  expect(await has(/^shop$/)).toBe(true)

  await $.tool.call({ tool: 'Edit', file_path: 'D:\\work\\shop\\src\\deep\\a.ts', old_string: 'a', new_string: 'b' } as never)
  await time.advance(100)
  expect(await shows('gleam:D:/work/shop/src/deep/a.ts')).toBe(true)
  await time.advance(12_000)
  expect(await shows('open:D:/work/shop/src/deep/a.ts')).toBe(false)

  // Opening could run a script there, so the second press only shows where the file is.
  await ui.press({ key: 'open:D:/work/shop/b.ts' })
  await ui.press({ key: 'open:D:/work/shop/b.ts' })
  expect(ran.filter(a => a[0] === 'explorer.exe')).toEqual([['explorer.exe', '/select,', 'D:\\work\\shop\\b.ts']])
  expect(ran.some(a => a.join(' ').includes('xdg-open'))).toBe(false)

  for (let i = 0; i < 2; i++) {
    await $.tool.call({ tool: 'Write', file_path: 'D:\\work\\api\\main.go', content: '' } as never)
    await time.advance(100)
  }
  expect(await has(/^api$/)).toBe(true)
  await ui.press({ key: 'files-home' })
  expect(await has(/^shop$/)).toBe(true)
  await ui.press({ key: 'files-up' })
  await ui.press({ key: 'files-up' })
  expect(await has(/^D:$/)).toBe(true)
  await ui.unmount()
})

test('120 rows of the heaviest icons still draw', async ($, on) => {
  on('session.root', () => ({ value: '/work/shop' }) as never)
  on('fs.list', () => ({ value: Array.from({ length: 200 }, (_, i) => ({ name: `a-rather-long-file-name-${i}.svelte`, kind: 'file', size: 1, mtimeMs: T0, isLink: false })) }) as never)
  const time = await begin($, on)
  await time.advance(1_000)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  for (let i = 0; i < 7; i++) await ui.press({ key: 'files-more' })
  expect(await ui.find({ type: 'Text', text: /^120 of 200$/ })).toBeTruthy()
  await ui.unmount()
})

for (const surface of ['desktop', 'terminal'] as const) {
  test(`every agent at work shows; the finished ones come back as places free up: ${surface}`, async ($, on) => {
    let n = 0
    on('agent.spawn', () => ({ model: 'claude-sonnet-5-6', agentId: `ag${++n}` }))
    const time = await begin($, on)
    for (let i = 1; i <= 10; i++) await $.agent.spawn({ tool_use_id: `u${i}`, prompt: 'p', description: `Job ${i}.`, subagentType: 'Explore', provider: { plugin: 'engine', tier: 'core' }, parentModel: 'm' } as never)
    const end = async (i: number) => {
      await time.advance(1_000)
      await $.turn.complete({ turnId: `ag${i}`, agentId: `ag${i}`, answer: '', durationMs: 1, isAborted: false, reason: 'answer' })
    }
    const ui = await $.ui.mount({ ...pane('dock'), surface })
    const has = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))
    const jobs = async () => {
      const seen: number[] = []
      for (let i = 1; i <= 10; i++) if (await has(new RegExp(`Job ${i}\\.`))) seen.push(i)
      return seen
    }
    expect(await jobs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    // A crowd: no model or state under each.
    expect(await has(/Sonnet 5.6/)).toBe(false)
    for (const i of [1, 2, 3, 4]) await end(i)
    expect(await has(/^6 working$/)).toBe(true)
    expect(await has(/Done · 4/)).toBe(true)
    expect(await has(/Sonnet 5.6/)).toBe(true)
    expect(await jobs()).toEqual([5, 6, 7, 8, 9, 10])
    // Hidden, not gone.
    await ui.press({ key: 'done-open' })
    expect(await jobs()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    await ui.press({ key: 'done-open' })
    await end(5)
    expect(await jobs()).toEqual([5, 6, 7, 8, 9, 10])
    for (const i of [6, 7, 8, 9]) await end(i)
    expect(await jobs()).toEqual([6, 7, 8, 9, 10])
    await ui.press({ key: 'done-next' })
    expect(await jobs()).toEqual([2, 3, 4, 5, 10])
    // One more finishes: the page being read stays.
    await end(10)
    expect(await jobs()).toEqual([2, 3, 4, 5])
    await ui.press({ key: 'done-next' })
    expect(await jobs()).toEqual([1, 2, 3, 4])
    await ui.press({ key: 'done-prev' })
    await ui.press({ key: 'done-prev' })
    expect(await jobs()).toEqual([7, 8, 9, 10])
    await ui.unmount()
  })
}

for (const surface of ['desktop', 'terminal'] as const) {
  test(`the Tests card: absent until tests run, failures by name, green after: ${surface}`, async ($, on) => {
    let res: unknown
    on('tool.call', () => res as never)
    const time = await begin($, on)
    const ui = await $.ui.mount({ ...pane('dock'), surface })
    const has = async (text: RegExp) => Boolean(await ui.find({ type: 'Text', text }))
    const run = async (command: string, stdout: string, isError = false) => {
      res = { result: { stdout, stderr: '', interrupted: false }, text: stdout, ...(isError ? { isError: true } : {}) }
      await $.tool.call({ tool: 'Bash', command } as never)
    }
    await run('ls', outputs.pytest)
    expect(await ui.find({ key: 'fold-tests' })).toBeFalsy()
    await run('pytest', outputs.pytest, true)
    expect(await has(/^6 failed · 1 passed$/)).toBe(true)
    expect(await has(/test_discount/)).toBe(true)
    expect(await has(/test_setup/)).toBe(false)
    expect(await has(/no database/)).toBe(false)
    await ui.press({ key: 'tests-next' })
    await ui.press({ key: 'test-5' })
    expect(await has(/RuntimeError: no database/)).toBe(true)
    await ui.press({ key: 'test-5' })
    expect(await has(/RuntimeError: no database/)).toBe(false)
    await run('pytest', '7 passed in 0.10s')
    expect(await has(/^✓ 7 passed$/)).toBe(true)
    expect(await has(/test_setup/)).toBe(false)
    await time.advance(1_000)
    await $.session.end({ reason: 'clear' } as never).catch(() => {})
    expect(await ui.find({ key: 'fold-tests' })).toBeFalsy()
    await ui.unmount()
  })
}

test('tests run in the background, or with an output cut short, are read from disk', async ($, on) => {
  const disk: Record<string, string> = { '/t/b1.output': outputs.pytest, '/t/long.txt': outputs.jest }
  on('fs.stat', (_, e) => ({ value: { size: disk[posix(e)]!.length } }) as never)
  on('fs.read', (_, e) => ({ value: disk[posix(e)] }) as never)
  let result: Record<string, unknown> = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', backgroundOutputPath: '/t/b1.output' }
  on('tool.call', () => ({ result }) as never)
  const time = await begin($, on)
  const ui = await $.ui.mount({ ...pane('dock'), surface: 'desktop' })
  await $.tool.call({ tool: 'Bash', command: 'pytest', run_in_background: true } as never)
  expect(await ui.find({ key: 'fold-tests' })).toBeFalsy()
  await $.prompt.submit({ text: '<task-id>b1</task-id><status>failed</status><summary>x failed (exit code 1)</summary>', origin: { kind: 'task-notification' } } as never)
  await time.advance(1_000)
  expect(await ui.find({ type: 'Text', text: /^6 failed · 1 passed$/ })).toBeTruthy()
  result = { stdout: 'cut...', stderr: '', interrupted: false, persistedOutputPath: '/t/long.txt' }
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)
  expect(await ui.find({ type: 'Text', text: /^2 failed · 1 passed$/ })).toBeTruthy()
  await ui.unmount()
})
