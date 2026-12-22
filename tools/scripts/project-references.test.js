import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const folders = ['apps', 'packages'].flatMap((group) =>
  readdirSync(path.join(root, group))
    .map((name) => path.join(root, group, name))
    .filter((folder) => existsSync(path.join(folder, 'tsconfig.test.json'))),
)
const byName = new Map(
  folders.map((folder) => [
    JSON.parse(readFileSync(path.join(folder, 'package.json'), 'utf8')).name,
    folder,
  ]),
)

/** The folders a project file names under `references`. */
function references(configFile) {
  const { config, error } = ts.readConfigFile(configFile, ts.sys.readFile)
  assert.equal(error, undefined, configFile)
  return new Set(
    (config.references ?? []).map((entry) => path.resolve(path.dirname(configFile), entry.path)),
  )
}

/** The workspace packages the TypeScript files of a package import. */
function workspaceImports(folder, wanted) {
  const imported = new Map()
  for (const file of readdirSync(path.join(folder, 'src'), { recursive: true })) {
    if (!/\.tsx?$/.test(file) || !wanted(file)) continue
    const source = readFileSync(path.join(folder, 'src', file), 'utf8')
    for (const [, name] of source.matchAll(/(?:from|import\()\s*'(@harness\/[\w-]+)/g)) {
      const target = byName.get(name)
      if (target && target !== folder) imported.set(target, file)
    }
  }
  return imported
}

const isTest = (file) => /\.test(?:-support)?\.tsx?$/.test(file)

// `tsc -b` calls a project up to date, and builds in the wrong order in a clean clone, when a
// package it reads is missing from its references.
test('every project lists the workspace packages it imports', () => {
  assert.ok(folders.length > 10)
  for (const folder of folders) {
    const label = path.relative(root, folder)
    const own = references(path.join(folder, 'tsconfig.json'))
    for (const [target, file] of workspaceImports(folder, (name) => !isTest(name))) {
      assert.ok(own.has(target), `${label}/tsconfig.json: ${path.basename(target)} (${file})`)
    }
    const tests = references(path.join(folder, 'tsconfig.test.json'))
    // apps/ui has its tests in the main project.
    const both = new Set([...tests, ...(tests.has(folder) ? [] : own)])
    for (const [target, file] of workspaceImports(folder, isTest)) {
      assert.ok(both.has(target), `${label}/tsconfig.test.json: ${path.basename(target)} (${file})`)
    }
  }
})
