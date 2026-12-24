import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { load } from 'js-yaml'
import { repositoryRoot } from './release-manifest.js'
import { framesFrom, machFiles, packagerArguments, testBuildNames } from './test-build.js'

const commit = '0123456789abcdef0123456789abcdef01234567'

test('a test build names its run and commit, in the app and in the file', () => {
  assert.deepEqual(testBuildNames('0.6.0', commit, '812', 'win32', 'x64'), {
    version: '0.6.0-test.812+0123456',
    file: 'Syntax-test-812-0123456-win-x64',
  })
  assert.equal(
    testBuildNames('0.6.0', commit, '812', 'darwin', 'arm64').file,
    'Syntax-test-812-0123456-mac-arm64',
  )
  assert.throws(() => testBuildNames('0.6.0', 'dev', '812', 'win32', 'x64'))
  assert.throws(() => testBuildNames('0.6.0', commit, '', 'win32', 'x64'))
})

test('it is packaged as a developer build that is never published', () => {
  for (const platform of ['win32', 'darwin']) {
    const names = testBuildNames('0.6.0', commit, '812', platform, 'x64')
    const args = packagerArguments({ platform, arch: 'x64', directory: '/out', commit, names })
    assert.equal(args[args.indexOf('--publish') + 1], 'never')
    assert.ok(args.includes(`--config.extraMetadata.tastecodeTestBuild=${commit}`))
    assert.ok(args.includes('--config.extraMetadata.tastecodeEdition=dev'))
    assert.ok(args.includes(`--config.artifactName=${names.file}.\${ext}`))
    // Signed for one Mac only: enough for Apple silicon to start it, and no certificate.
    assert.equal(args.includes('--config.mac.identity=-'), platform === 'darwin')
  }
})

test('the ordinary CI run stays as it is, and the test build can publish nothing', async () => {
  const source = await readFile(path.join(repositoryRoot, '.github', 'workflows', 'ci.yml'), 'utf8')
  const workflow = load(source)
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'])
  assert.equal(workflow.on.workflow_dispatch.inputs.test_build.default, false)
  assert.deepEqual(Object.keys(workflow.jobs), ['check', 'test-build'])
  const { check, 'test-build': build } = workflow.jobs
  assert.equal(check.if, undefined)
  assert.equal(build.if, 'inputs.test_build')
  assert.equal(build.needs, undefined)
  assert.deepEqual(build.permissions, { contents: 'read' })
  assert.doesNotMatch(source, /secrets\.|GITHUB_TOKEN|github\.token|gh release/)
  for (const step of build.steps) {
    if (step.uses) assert.match(step.uses, /^[\w/-]+@[a-f0-9]{40}$/)
    if (step.uses?.startsWith('actions/upload-artifact@'))
      assert.equal(step.with['retention-days'], 14)
  }
})

test('only answers of the app’s own server count as answers', () => {
  const events = [
    { method: 'Network.webSocketCreated', params: { requestId: '1', url: 'ws://127.0.0.1:4311/' } },
    { method: 'Network.webSocketCreated', params: { requestId: '2', url: 'ws://127.0.0.1:9/' } },
    { method: 'Network.webSocketFrameSent', params: { requestId: '1' } },
    { method: 'Network.webSocketFrameReceived', params: { requestId: '1' } },
    { method: 'Network.webSocketFrameReceived', params: { requestId: '2' } },
  ]
  assert.equal(framesFrom(events, '4311'), 1)
  assert.equal(framesFrom(events, '5000'), 0)
})

test('programs and libraries are found wherever they are in the app', async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'mach-'))
  try {
    const deep = path.join(folder, 'Contents', 'Resources')
    await mkdir(deep, { recursive: true })
    const files = {
      helper: 'cffaedfe0c000001',
      'universal.node': 'cafebabe00000002',
      'Some.class': 'cafebabe00000041',
      'text.txt': '2321206e6f646500',
      empty: '',
    }
    for (const [name, hex] of Object.entries(files))
      await writeFile(path.join(deep, name), Buffer.from(hex, 'hex'))
    const found = (await machFiles(folder)).map((file) => path.basename(file)).sort()
    assert.deepEqual(found, ['helper', 'universal.node'])
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
