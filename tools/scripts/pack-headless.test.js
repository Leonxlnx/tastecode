import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { gunzipSync } from 'node:zlib'
import { tarEntries } from '../../packages/default-skills/scripts/skill-media.mjs'
import { packHeadless } from './pack-headless.js'
import { tarball } from './pack-headless-tar.js'

async function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, ...name.split('/'))
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content instanceof Object ? JSON.stringify(content) : content)
  }
}

/** A checkout with a server, two workspace packages and what they installed. */
async function checkout(t, changes = {}) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pack-headless-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  await write(root, {
    'package.json': { engines: { node: '>=22.18.0' } },
    'product.json': { name: 'Example', osName: 'Example' },
    LICENSE: 'license',
    NOTICE: 'notice',
    'THIRD_PARTY_NOTICES.md': 'notices',
    'licenses/one.txt': 'one',
    'apps/desktop/package.json': { version: '1.2.3' },
    'apps/server/package.json': {
      name: '@harness/server',
      type: 'module',
      dependencies: {
        '@harness/one': 'workspace:*',
        '@napi-rs/keyring': '^1.0.0',
        'node-pty': '^1.0.0',
        ws: '^8.0.0',
      },
      devDependencies: { vitest: '^4.0.0' },
    },
    'apps/server/node_modules/@napi-rs/keyring/package.json': { version: '1.0.5' },
    'apps/server/node_modules/node-pty/package.json': { version: '1.0.0' },
    'apps/server/node_modules/ws/package.json': { version: '8.2.1' },
    'apps/server/src/cli.ts': '',
    'apps/server/dist/cli.js':
      "import { say } from '@harness/one/say'\nsay(process.argv.slice(2))\n//# sourceMappingURL=cli.js.map",
    'apps/server/dist/cli.js.map': '{}',
    'apps/server/src/cli.test.ts': '',
    'apps/server/dist/deleted-long-ago.js': "import 'nothing-anyone-has'",
    'packages/one/package.json': {
      name: '@harness/one',
      type: 'module',
      exports: { './say': { types: './dist/say.d.ts', default: './dist/say.js' } },
      dependencies: { '@harness/two': 'workspace:*' },
    },
    'packages/one/src/say.ts': '',
    'packages/one/dist/say.js': "export { say } from '@harness/two'\n",
    'packages/two/package.json': {
      name: '@harness/two',
      type: 'module',
      exports: { '.': { default: './dist/index.js' } },
    },
    'packages/two/src/index.ts': '',
    'packages/two/dist/index.js':
      'export const say = (value) => console.log(JSON.stringify(value))\n',
    'packages/unused/package.json': { name: '@harness/unused' },
    ...changes,
  })
  return root
}

async function pack(root, options = {}) {
  const output = path.join(root, 'out', 'host.tgz')
  await packHeadless({ root, output, ...options })
  const entries = [...tarEntries(gunzipSync(await readFile(output)))]
  return new Map(entries.map(({ name, body }) => [name, body.toString('utf8')]))
}

/** The package as npm would leave it on a disk, away from the checkout. */
async function unpacked(t) {
  const files = await pack(await checkout(t))
  const folder = await mkdtemp(path.join(os.tmpdir(), 'pack-headless-installed-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await write(folder, Object.fromEntries(files))
  return path.join(folder, 'package', 'bin', 'syntax-host.js')
}

const node = (args) => spawnSync(process.execPath, args, { encoding: 'utf8', windowsHide: true })

test('the command hands its arguments to `devices`, once', async (t) => {
  const command = await unpacked(t)
  for (const args of [
    ['start', '--port', '1'],
    ['devices', 'start', '--port', '1'],
  ]) {
    const { stdout, stderr } = node([command, ...args])
    assert.equal(stdout, '["devices","start","--port","1"]\n', stderr)
  }
  assert.equal(node([command]).stdout, '["devices"]\n')
})

test('an older Node.js is told what it needs', async (t) => {
  const command = await unpacked(t)
  const older = (version) =>
    `data:text/javascript,Object.defineProperty(process,'versions',{value:{node:'${version}'}})`
  const refused = node(['--import', older('22.17.9'), command, 'start'])
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /needs Node\.js 22\.18 or newer/)
  assert.equal(refused.stdout, '')
  assert.equal(node(['--import', older('24.0.0'), command, 'start']).status, 0)
})

test('npm sees exact registry versions and no workspace package', async (t) => {
  const files = await pack(await checkout(t))
  const manifest = JSON.parse(files.get('package/package.json'))
  assert.deepEqual(manifest.dependencies, { ws: '8.2.1' })
  assert.deepEqual(manifest.optionalDependencies, { '@napi-rs/keyring': '1.0.5' })
  assert.deepEqual(manifest.engines, { node: '>=22.18.0' })
  assert.equal(manifest.version, '1.2.3')
  assert.equal(manifest.private, true)
  assert.doesNotMatch(JSON.stringify(manifest), /@harness|workspace:|file:|link:/)
})

test('only compiled code of files that still exist is packed', async (t) => {
  const files = await pack(await checkout(t))
  assert.deepEqual(
    [...files.keys()].filter((name) => name.startsWith('package/lib/')),
    [
      'package/lib/apps/server/dist/cli.js',
      'package/lib/apps/server/package.json',
      'package/lib/node_modules/@harness/one/dist/say.js',
      'package/lib/node_modules/@harness/one/package.json',
      'package/lib/node_modules/@harness/two/dist/index.js',
      'package/lib/node_modules/@harness/two/package.json',
    ],
  )
  assert.doesNotMatch(files.get('package/lib/apps/server/dist/cli.js'), /sourceMappingURL/)
})

test('skills are packed only when asked for', async (t) => {
  const root = await checkout(t, { 'bundle/skills/one/SKILL.md': 'skill' })
  const name = 'package/lib/packages/default-skills/bundle/skills/one/SKILL.md'
  assert.equal((await pack(root)).has(name), false)
  assert.equal((await pack(root, { skills: path.join(root, 'bundle') })).get(name), 'skill')
})

test('a package that would not work elsewhere is refused', async (t) => {
  const dist = 'packages/two/dist/index.js'
  const cases = [
    [{ [dist]: "import 'left-pad'" }, /needs left-pad/],
    [{ [dist]: "const load = () => import('./gone.js')" }, /needs \.\/gone\.js/],
    [{ [dist]: "import '@harness/one/hidden'" }, /needs @harness\/one\/hidden/],
    [{ [dist]: "new URL('../pictures/', import.meta.url)" }, /needs the file \.\.\/pictures\//],
    [{ 'packages/two/src/new.ts': '' }, /not compiled \(no dist\/new\.js\)/],
  ]
  for (const [changes, message] of cases)
    await assert.rejects(pack(await checkout(t, changes)), message)
})

test('a file that names a folder of this computer is refused', async (t) => {
  const root = await checkout(t)
  await write(root, {
    'packages/two/dist/index.js': `const at = ${JSON.stringify(path.join(root, 'x'))}`,
  })
  await assert.rejects(pack(root), /names a folder of this computer/)
})

test('the archive keeps long paths and refuses what does not fit', () => {
  const file = { body: Buffer.from('body'), mode: 0o644 }
  const long = `${'a'.repeat(90)}/${'b'.repeat(60)}/${'c'.repeat(95)}`
  const [entry] = tarEntries(gunzipSync(tarball([[long, file]])))
  assert.equal(entry.name, long)
  assert.equal(entry.body.toString(), 'body')
  assert.throws(() => tarball([['d'.repeat(101), file]]), /too long/)
})
