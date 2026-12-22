import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const ui = path.join(root, 'apps', 'ui')
const vite = await import(
  pathToFileURL(createRequire(path.join(ui, 'package.json')).resolve('vite')).href
)

const uiConfig = (command) => vite.resolveConfig({ root: ui, logLevel: 'silent' }, command)

test('the interface of `pnpm dev` reads the sources of the contracts, as its server does', async () => {
  const config = await uiConfig('serve')
  const resolved = await config.createResolver()(
    '@harness/contracts',
    path.join(ui, 'src/main.tsx'),
  )
  assert.equal(path.resolve(resolved), path.join(root, 'packages', 'contracts', 'src', 'index.ts'))
  // Naming conditions replaces Vite's own list, which other packages depend on.
  const { conditions } = config.environments.client.resolve
  for (const condition of vite.defaultClientConditions)
    assert.ok(conditions.includes(condition), condition)
})

test('a build of the interface reads built packages', async () => {
  const { conditions } = (await uiConfig('build')).environments.client.resolve
  assert.ok(!conditions.includes('@harness/source'))
})
