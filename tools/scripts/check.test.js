import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { changedFiles, changedParts, runParts, wantedParts } from './check.js'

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
  assert.deepEqual(tools.lint.command.slice(2), ['tools/scripts/dev.js'])
  // More names than a Windows command line can hold: the whole tree instead.
  const many = changedParts(
    Array.from({ length: 1000 }, (_, i) => `apps/ui/src/file-number-${i}.ts`),
  )
  assert.equal(many.lint.command.at(-1), '.')
})

test('parts are chosen by name, and a wrong name is an error', () => {
  const all = () => ({ format: 1, lint: 2, 'tool-tests': 3, tests: 4 })
  const changed = () => ({ format: 5, tests: 6 })
  assert.deepEqual(wantedParts([], all, changed), all())
  assert.deepEqual(wantedParts(['format', 'lint'], all, changed), { format: 1, lint: 2 })
  assert.deepEqual(wantedParts(['test'], all, changed), { 'tool-tests': 3, tests: 4 })
  assert.deepEqual(wantedParts(['changed'], all, changed), changed())
  // Nothing to lint among the changed files is fine.
  assert.deepEqual(wantedParts(['changed', 'format', 'lint'], all, changed), { format: 5 })
  assert.throws(() => wantedParts(['typo'], all, changed), /No part named "typo"/)
})
