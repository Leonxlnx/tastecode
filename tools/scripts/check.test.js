import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { allParts, changedFiles, changedParts, runParts, wantedParts } from './check.js'

const node = (source) => ({ command: [process.execPath, '-e', source] })

test('a failing part hides no other, and its whole output is shown', async () => {
  let output = ''
  const results = await runParts(
    {
      broken: node("console.log('first line'); console.error('the reason'); process.exit(3)"),
      fine: node("for (let line = 1; line <= 20; line++) console.log('line ' + line + '.')"),
    },
    (text) => (output += text),
  )
  assert.deepEqual(
    results.map(({ name, ok }) => [name, ok]),
    [
      ['broken', false],
      ['fine', true],
    ],
  )
  assert.match(output, /FAILED broken/)
  assert.match(output, /first line/)
  assert.match(output, /the reason/)
  assert.match(output, /line 20\./)
  assert.doesNotMatch(output, /line 1\./)
})

test('a part starts only after the one it waits for, also when that one failed', async () => {
  const order = []
  await runParts(
    { second: { ...node(''), after: 'first' }, first: node('process.exit(1)') },
    (text) => order.push(...(text.match(/(?<=(?:ok|FAILED) +)(?:first|second)(?= \()/g) ?? [])),
  )
  assert.deepEqual(order, ['first', 'second'])
})

test('a command that cannot start counts as failed', async () => {
  const [result] = await runParts({ missing: { command: ['no-such-command-here'] } }, () => {})
  assert.equal(result.ok, false)
})

test('changed files are the committed, edited and new ones since the branch left its base', async (t) => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'check-changed-'))
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }))
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
      cwd: folder,
      windowsHide: true,
      stdio: 'pipe',
    })
  const write = (name, text) => writeFile(path.join(folder, name), text)
  git('init', '-b', 'main')
  await write('same.js', '1')
  await write('edited.js', '1')
  await write('removed.js', '1')
  git('add', '.')
  git('commit', '-m', 'base')
  git('checkout', '-b', 'work')
  await write('committed.js', '1')
  await rm(path.join(folder, 'removed.js'))
  git('add', '.')
  git('commit', '-m', 'work')
  await write('edited.js', '2')
  await write('new.js', '1')
  assert.deepEqual(changedFiles('main', folder).sort(), ['committed.js', 'edited.js', 'new.js'])
})

test('the quick check lints only code, and runs the tool tests only for the tools', () => {
  const docs = changedParts(['docs/ROADMAP.md'])
  assert.deepEqual(Object.keys(docs).sort(), ['format', 'tests', 'typecheck'])
  const tools = changedParts(['tools/scripts/dev.js', 'docs/ROADMAP.md'])
  assert.ok(tools['tool-tests'])
  assert.equal(tools.lint.command.at(-1), 'tools/scripts/dev.js')
  assert.ok(!tools.lint.command.includes('docs/ROADMAP.md'))
  // More names than a Windows command line can hold: the whole tree instead.
  const many = changedParts(
    Array.from({ length: 1000 }, (_, i) => `apps/ui/src/file-number-${i}.ts`),
  )
  assert.equal(many.lint.command.at(-1), '.')
})

test('a change to files oxlint ignores is nothing to lint, not a failure', async () => {
  const { lint } = changedParts(['tools/oxlint/anti-slop/index.ts'])
  let output = ''
  const [result] = await runParts({ lint }, (text) => (output += text))
  assert.ok(result.ok, output)
})

test('the quick check covers the phone app when its code or the contracts changed', () => {
  const phone = { 'phone-types': node(''), 'phone-tests': node('') }
  for (const file of ['apps/mobile/src/link.ts', 'packages/contracts/src/protocol.ts']) {
    const parts = changedParts([file], phone)
    assert.ok(parts['phone-types'] && parts['phone-tests'], file)
    // Without its install the phone app has no checks to run.
    assert.deepEqual(
      Object.keys(changedParts([file], {})).filter((name) => name.startsWith('phone')),
      [],
    )
  }
  assert.equal(changedParts(['apps/ui/src/App.tsx'], phone)['phone-types'], undefined)
})

test('parts are chosen by name, and a wrong name is an error', () => {
  const all = () => ({ format: 1, lint: 2, 'tool-tests': 3, tests: 4, build: 7 })
  const changed = () => ({ format: 5, tests: 6 })
  const parts = (...args) => wantedParts(args, all, changed).parts
  assert.deepEqual(parts(), all())
  assert.deepEqual(parts('format', 'lint'), { format: 1, lint: 2 })
  assert.deepEqual(parts('test'), { 'tool-tests': 3, tests: 4 })
  assert.deepEqual(parts('changed'), changed())
  assert.throws(() => parts('typo'), /No part named "typo"/)
  assert.throws(() => parts('changed', 'typo'), /No part named "typo"/)
})

test('a named part that does not run is reported, and the build runs when it is named', () => {
  const all = () => ({ format: 1, lint: 2, build: 7 })
  const changed = () => ({ format: 5 })
  assert.deepEqual(wantedParts(['changed', 'format', 'lint'], all, changed), {
    parts: { format: 5 },
    skipped: ['lint'],
  })
  assert.deepEqual(wantedParts(['changed', 'build'], all, changed), {
    parts: { build: 7 },
    skipped: [],
  })
  assert.deepEqual(wantedParts(['changed'], all, changed), { parts: { format: 5 }, skipped: [] })
  // The real list has the part the quick check leaves out under this name.
  assert.ok(allParts().build)
})
