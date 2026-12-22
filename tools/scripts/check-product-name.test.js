import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {
  LEGACY_NAME,
  LEGACY_OS_NAME,
  checkProductName,
  classify,
  evaluate,
  globToRegExp,
  legacyMatches,
  readAllowlist,
  repositoryRoot,
} from './check-product-name.js'

const earlier = { name: LEGACY_NAME, osName: LEGACY_OS_NAME }
const renamed = { name: 'Example', osName: 'Example' }

function entry(fields) {
  const full = { kind: 'identity', reason: 'a reason long enough', index: 1, ...fields }
  return { ...full, fileTest: globToRegExp(full.files), lineTest: new RegExp(full.pattern) }
}

const match = (file, text, line = 1) => ({ file, line, text })
const noText = () => ''

test('the checkout writes the earlier name only where the allowlist says why', (context) => {
  let result
  try {
    result = checkProductName()
  } catch (error) {
    if (error.code === 'ENOENT') return context.skip('git is not available in this checkout')
    throw error
  }
  assert.deepEqual(result.problems, [])
})

test('after a rename, only the pending entries are left to do in code', (context) => {
  let matches
  try {
    matches = legacyMatches()
  } catch (error) {
    if (error.code === 'ENOENT') return context.skip('git is not available in this checkout')
    throw error
  }
  const entries = readAllowlist()
  const classified = classify(matches, entries, (file) =>
    readFileSync(path.join(repositoryRoot, file), 'utf8'),
  )
  const pending = classified.filter((m) => m.kind === 'listed' && m.entry.kind === 'pending')
  const { problems } = evaluate(classified, entries, renamed)
  assert.equal(problems.length, pending.length)
  assert.ok(problems.every((problem) => problem.includes('still the earlier name')))
})

test('a name written into code fails before and after a rename', () => {
  const classified = classify([match('apps/x/src/a.ts', "  title: 'TasteCode',")], [], noText)
  assert.equal(classified[0].kind, 'code')
  for (const product of [earlier, renamed]) {
    assert.equal(evaluate(classified, [], product).problems.length, 1)
  }
})

test('pending text is allowed until product.json names something else; identity always', () => {
  const pending = entry({ files: 'apps/x/**', pattern: 'TasteCode', kind: 'pending', index: 1 })
  const identity = entry({ files: 'apps/y/a.ts', pattern: "'TasteCode'", index: 2 })
  const entries = [pending, identity]
  const classified = classify(
    [
      match('apps/x/src/b.ts', "throw new Error('TasteCode failed')"),
      match('apps/y/a.ts', "'TasteCode'"),
    ],
    entries,
    noText,
  )
  assert.deepEqual(
    classified.map((m) => m.entry),
    [pending, identity],
  )
  assert.deepEqual(evaluate(classified, entries, earlier).problems, [])
  const after = evaluate(classified, entries, renamed).problems
  assert.equal(after.length, 1)
  assert.match(after[0], /apps\/x\/src\/b\.ts:1/)
})

test('kept text never fails: it waits for a decision on its wording', () => {
  const kept = entry({ files: 'apps/z/a.ts', pattern: 'TasteCode', kind: 'kept' })
  const classified = classify([match('apps/z/a.ts', "author: 'TasteCode'")], [kept], noText)
  assert.equal(classified[0].entry, kept)
  for (const product of [earlier, renamed]) {
    assert.deepEqual(evaluate(classified, [kept], product).problems, [])
  }
})

test('an entry that matches nothing fails, so the list cannot rot', () => {
  const unused = entry({ files: 'apps/gone.ts', pattern: 'TasteCode' })
  const { problems } = evaluate([], [unused], earlier)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /matches nothing/)
})

test('comments, tests and docs are reported, and fail only with --strict after a rename', () => {
  const text = (file) =>
    file === 'apps/x/block.ts' ? 'const a = 1\n/**\n * TasteCode runs it\n */\n' : ''
  const classified = classify(
    [
      match('apps/x/a.ts', '  // TasteCode runs it'),
      match('apps/x/block.ts', ' * TasteCode runs it', 3),
      match('apps/x/a.tsx', "        {/* TasteCode's: the update row */}"),
      match('apps/x/a.tsx', "          ? // TasteCode's: the update row"),
      match('apps/x/a.test.ts', "expect(x).toBe('TasteCode')"),
      match('docs/RELEASING.md', 'TasteCode releases'),
      match('NOTICE', 'TasteCode'),
    ],
    [],
    text,
  )
  assert.deepEqual(
    classified.map((m) => m.kind),
    ['comment', 'comment', 'comment', 'comment', 'test', 'docs', 'docs'],
  )
  assert.deepEqual(evaluate(classified, [], earlier, { strict: true }).problems, [])
  assert.deepEqual(evaluate(classified, [], renamed).problems, [])
  assert.equal(evaluate(classified, [], renamed, { strict: true }).problems.length, 7)
})

test('a name in rendered text beside a comment form is still code', () => {
  const classified = classify(
    [
      match('apps/x/a.tsx', "          {title ?? 'TasteCode'}"),
      match('apps/x/a.tsx', "          : 'TasteCode'"),
    ],
    [],
    noText,
  )
  assert.deepEqual(
    classified.map((m) => m.kind),
    ['code', 'code'],
  )
})

test('a line after a closed block comment is code again', () => {
  const text = () => '/* a */\nconst x = 1\n/*\n x\n*/\nconst name = "TasteCode"\n'
  const classified = classify([match('apps/x/a.ts', 'const name = "TasteCode"', 6)], [], text)
  assert.equal(classified[0].kind, 'code')
})

test('product.json, the contracts constants and the desktop manifest are mirrors', () => {
  const classified = classify(
    [
      match('product.json', '  "name": "TasteCode",'),
      match('packages/contracts/src/product.ts', "export const PRODUCT_NAME = 'TasteCode'"),
      match('apps/desktop/package.json', '  "productName": "Taste Code",'),
    ],
    [],
    noText,
  )
  assert.deepEqual(
    classified.map((m) => m.kind),
    ['mirror', 'mirror', 'mirror'],
  )
})

test('globs match whole paths', () => {
  assert.ok(globToRegExp('apps/mobile/**').test('apps/mobile/src/a.ts'))
  assert.ok(globToRegExp('packages/adapter-*/src/**').test('packages/adapter-codex/src/a/b.ts'))
  assert.ok(!globToRegExp('packages/adapter-*/src/**').test('packages/design-agent/src/a.ts'))
  assert.ok(globToRegExp('docs/**').test('docs/a.md'))
  assert.ok(!globToRegExp('apps/desktop/src/main.ts').test('apps/desktop/src/main.tsx'))
  assert.ok(!globToRegExp('apps/x/a.ts').test('apps/x/aXts'))
})
