import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')

/** Starts a worker thread the way the tests and `pnpm dev` do; resolves to its first message. */
async function firstMessage(file, workerData) {
  const worker = new Worker(pathToFileURL(file), {
    workerData,
    execArgv: [
      '--conditions=@harness/source',
      '--import',
      pathToFileURL(path.join(here, 'worker-sources.js')).href,
    ],
  })
  try {
    return (await once(worker, 'message'))[0]
  } finally {
    await worker.terminate()
  }
}

async function temporaryFolder(t) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'worker-sources-'))
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }))
  return folder
}

// Each fails when a file the worker loads needs more than its types removed.
test('the usage worker runs from its sources', async (t) => {
  const cacheFile = path.join(await temporaryFolder(t), 'none.json')
  const message = await firstMessage(path.join(root, 'apps/server/src/usage-history-worker.ts'), {
    kind: 'load',
    cacheFile,
  })
  assert.equal(message.type, 'complete', message.message)
})

test('the worker that reads a long Claude transcript runs from its sources', async (t) => {
  const folder = await temporaryFolder(t)
  const locator = path.join(folder, 'transcript.jsonl')
  const id = '11111111-1111-4111-8111-111111111111'
  const row = {
    type: 'user',
    uuid: '22222222-2222-4222-8222-222222222222',
    parentUuid: null,
    sessionId: id,
    cwd: folder,
    timestamp: '2026-01-01T00:00:00.000Z',
    message: { role: 'user', content: 'Hello' },
  }
  await writeFile(locator, `${JSON.stringify(row)}\n`)
  const message = await firstMessage(
    path.join(root, 'packages/adapter-claude-code/src/history-worker.ts'),
    { locator, session: { id, title: 'Chat', workspacePath: folder } },
  )
  assert.equal(message.error, undefined)
  assert.match(JSON.stringify(message.events), /Hello/)
})

test('syntax that newer Node versions cannot turn into code is refused by every version', async (t) => {
  const file = path.join(await temporaryFolder(t), 'worker.ts')
  await writeFile(file, 'enum Color {\n  Red,\n}\nconsole.log(Color.Red)\n')
  await assert.rejects(firstMessage(file), { code: 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX' })
})
