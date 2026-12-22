import assert from 'node:assert/strict'
import net from 'node:net'
import path from 'node:path'
import test from 'node:test'
import { devStack, freePort, startDevStack } from './dev-stack.js'

const root = path.resolve('checkout')

test('a plain stack keeps its fixed ports and the real folders', async () => {
  const stack = await devStack({ root, env: {} })
  assert.equal(stack.serverPort, 4311)
  assert.equal(stack.uiPort, 5184)
  assert.deepEqual(stack.env, {
    HARNESS_PORT: '4311',
    HARNESS_UI_PORT: '5184',
    HARNESS_RENDERER_ORIGIN: 'http://127.0.0.1:5184',
    VITE_HARNESS_SERVER_URL: 'ws://127.0.0.1:4311',
  })
})

test('the server trusts the origin and the interface reaches the port that were chosen', async () => {
  const { env, uiUrl } = await devStack({
    root,
    env: { HARNESS_PORT: '4500', HARNESS_UI_PORT: '5510' },
  })
  assert.equal(uiUrl, 'http://127.0.0.1:5510')
  assert.equal(env.HARNESS_RENDERER_ORIGIN, uiUrl)
  assert.equal(env.VITE_HARNESS_SERVER_URL, 'ws://127.0.0.1:4500')
})

test('a port that is none, or one for both parts, is refused', async () => {
  for (const HARNESS_PORT of ['0', '70000', 'abc', '43.5']) {
    await assert.rejects(devStack({ root, env: { HARNESS_PORT } }), /HARNESS_PORT must be a port/)
  }
  await assert.rejects(
    devStack({ root, env: { HARNESS_PORT: '5000', HARNESS_UI_PORT: '5000' } }),
    /must differ/,
  )
})

test('an isolated stack has free ports and folders of its own', async () => {
  const ports = [51_001, 51_002]
  const stack = await devStack({ isolated: true, root, env: {}, pickPort: () => ports.shift() })
  assert.deepEqual([stack.serverPort, stack.uiPort], [51_001, 51_002])
  const folders = ['HARNESS_DATA_DIR', 'HARNESS_CONFIG_DIR', 'HARNESS_DESKTOP_DATA_DIR'].map(
    (name) => stack.env[name],
  )
  assert.equal(new Set(folders).size, 3)
  for (const folder of folders) {
    assert.ok(folder.startsWith(path.join(root, 'node_modules', '.cache')), folder)
  }
})

test('an isolated stack started inside the running app does not take the ports it inherited', async () => {
  const ports = [51_001, 51_002]
  const stack = await devStack({
    isolated: true,
    root,
    env: { HARNESS_PORT: '4311', HARNESS_UI_PORT: '5184' },
    pickPort: () => ports.shift(),
  })
  assert.deepEqual([stack.serverPort, stack.uiPort], [51_001, 51_002])
  assert.equal(stack.env.HARNESS_PORT, '51001')
  assert.equal(stack.env.HARNESS_UI_PORT, '51002')
  assert.equal(stack.env.VITE_HARNESS_SERVER_URL, 'ws://127.0.0.1:51001')
})

test('a free port can be listened on', async () => {
  const port = await freePort()
  const server = net.createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  await new Promise((resolve) => server.close(resolve))
})

test('nothing starts before the one build is done, and the window waits for the interface', async () => {
  const stack = await devStack({ root, env: {} })
  const steps = []
  let built
  let opened
  const started = startDevStack(stack, {
    build: () => new Promise((resolve) => (built = resolve)),
    run: (name, folder, args, env) => steps.push({ name, folder, args, env }),
    waitForPort: (port) => {
      assert.equal(port, stack.uiPort)
      return new Promise((resolve) => (opened = resolve))
    },
  })
  assert.deepEqual(steps, [])
  built()
  await new Promise(setImmediate)
  assert.deepEqual(
    steps.map(({ name }) => name),
    ['server', 'ui'],
  )
  opened()
  await started
  assert.deepEqual(
    steps.map(({ name }) => name),
    ['server', 'ui', 'desktop'],
  )
  const [server, ui, desktop] = steps.map(({ env }) => env)
  // Phone access is offered by the dev server alone; other builds leave it off.
  assert.equal(server.HARNESS_PHONE_ACCESS, '1')
  assert.equal(ui.HARNESS_PHONE_ACCESS, undefined)
  assert.equal(desktop.HARNESS_DEV_SERVER, stack.uiUrl)
})

test('a failed build starts nothing', async () => {
  const stack = await devStack({ root, env: {} })
  const steps = []
  await assert.rejects(
    startDevStack(stack, {
      build: () => Promise.reject(new Error('types')),
      run: (name) => steps.push(name),
      waitForPort: () => Promise.resolve(),
    }),
    /types/,
  )
  assert.deepEqual(steps, [])
})
