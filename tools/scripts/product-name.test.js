import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  microphoneUsageDescription,
  mirrors,
  readProduct,
  repositoryRoot,
  staleMirrors,
  validateProduct,
  writeMirrors,
} from './product-name.js'

/** A scratch copy of product.json and every mirror, so --write never touches the checkout. */
function scratchCopy(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'product-name-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const file of ['product.json', ...mirrors.map((mirror) => mirror.file)]) {
    cpSync(path.join(repositoryRoot, file), path.join(root, file), { recursive: true })
  }
  return root
}

test('every mirror in the checkout matches product.json', () => {
  assert.deepEqual(
    staleMirrors().map((mirror) => mirror.file),
    [],
    'Run node tools/scripts/product-name.js --write',
  )
})

test("today's names come from product.json", () => {
  const product = readProduct()
  const desktop = JSON.parse(readFileSync(path.join(repositoryRoot, 'apps/desktop/package.json')))
  const contracts = readFileSync(
    path.join(repositoryRoot, 'packages/contracts/src/product.ts'),
    'utf8',
  )
  assert.equal(desktop.productName, product.osName)
  assert.equal(
    desktop.build.mac.extendInfo.NSMicrophoneUsageDescription,
    microphoneUsageDescription(product.name),
  )
  assert.match(contracts, new RegExp(`^export const PRODUCT_NAME = '${product.name}'$`, 'm'))
  assert.match(contracts, new RegExp(`^export const PRODUCT_OS_NAME = '${product.osName}'$`, 'm'))
})

test('a new name reaches every mirror in one write, and nothing else in them changes', (t) => {
  const root = scratchCopy(t)
  const before = Object.fromEntries(
    mirrors.map((mirror) => [mirror.file, readFileSync(path.join(root, mirror.file), 'utf8')]),
  )
  const product = JSON.parse(readFileSync(path.join(root, 'product.json'), 'utf8'))
  writeFileSync(
    path.join(root, 'product.json'),
    JSON.stringify({ ...product, name: 'Example Name', osName: 'Example OS Name' }),
  )

  assert.deepEqual(
    staleMirrors(root).map((mirror) => mirror.file),
    mirrors.map((mirror) => mirror.file),
  )
  assert.deepEqual(
    writeMirrors(root),
    mirrors.map((mirror) => mirror.file),
  )
  assert.deepEqual(staleMirrors(root), [])

  const contracts = readFileSync(path.join(root, 'packages/contracts/src/product.ts'), 'utf8')
  assert.equal(
    contracts,
    before['packages/contracts/src/product.ts']
      .replace(/PRODUCT_NAME = '[^']*'/, "PRODUCT_NAME = 'Example Name'")
      .replace(/PRODUCT_OS_NAME = '[^']*'/, "PRODUCT_OS_NAME = 'Example OS Name'"),
  )
  const desktop = JSON.parse(readFileSync(path.join(root, 'apps/desktop/package.json'), 'utf8'))
  const original = JSON.parse(before['apps/desktop/package.json'])
  assert.equal(desktop.productName, 'Example OS Name')
  assert.equal(
    desktop.build.mac.extendInfo.NSMicrophoneUsageDescription,
    microphoneUsageDescription('Example Name'),
  )
  // The identity installed copies rely on stays.
  assert.equal(desktop.build.appId, original.build.appId)
  assert.equal(desktop.build.artifactName, original.build.artifactName)
  assert.deepEqual(desktop.build.nsis, original.build.nsis)
  assert.deepEqual(desktop.build.publish, original.build.publish)
  desktop.productName = original.productName
  desktop.build.mac.extendInfo.NSMicrophoneUsageDescription =
    original.build.mac.extendInfo.NSMicrophoneUsageDescription
  assert.deepEqual(desktop, original)
})

test('a name a file name, a string literal or NSIS cannot carry is refused', () => {
  for (const name of [
    '',
    ' Taste',
    'Taste ',
    'A/B',
    'A:B',
    "Leon's",
    'A"B',
    'A$B',
    'A`B',
    'A&B',
    'A (B)',
    'A.',
  ]) {
    assert.throws(() => validateProduct({ name, osName: 'Fine' }), /"name"/, name)
    assert.throws(() => validateProduct({ name: 'Fine', osName: name }), /"osName"/, name)
  }
  assert.throws(() => validateProduct({ name: 'x'.repeat(65), osName: 'Fine' }), /64/)
  assert.deepEqual(validateProduct({ name: 'Taste Code 2', osName: 'Taste-Code' }), {
    name: 'Taste Code 2',
    osName: 'Taste-Code',
  })
})
