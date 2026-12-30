import assert from 'node:assert/strict'
import test from 'node:test'
import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import net from 'node:net'
import { promisify } from 'node:util'
import vm from 'node:vm'
import {
  descendantProcesses,
  devStopTargets,
  netstatListeners,
  previousRunTarget,
  verifiedRemainingPids,
} from './dev-process-ownership.js'

const root = '/work/tastecode'
const row = (pid, ppid, command, started = 'Fri Oct  3 12:00:00 2026') => ({
  pid,
  ppid,
  command,
  started,
})
const snapshot = (...rows) => new Map(rows.map((process) => [process.pid, process]))
const listeners = new Map([[5183, new Set([3])]])

function serverLaunch() {
  const source = readFileSync(new URL('./dev.js', import.meta.url), 'utf8')
  const launch = source.match(/^run\('server'.*?\)$/ms)?.[0]
  assert.ok(launch)
  return launch
}

function serverEnvironment(VITE_URL) {
  let environment
  vm.runInNewContext(serverLaunch(), {
    VITE_URL,
    fleetWindowToken: 'test-launch',
    URL,
    run: (_name, _package, _args, env) => {
      environment = env
    },
  })
  return environment
}

test('the dev server gets the desktop proof for this launch', () => {
  assert.equal(serverEnvironment('http://127.0.0.1:5184').HARNESS_FLEET_WINDOW_TOKEN, 'test-launch')
})

test('the dev server trusts the same HTTP origin that Electron loads', () => {
  for (const VITE_URL of ['http://127.0.0.1:5183', 'http://127.0.0.1:5510']) {
    assert.equal(serverEnvironment(VITE_URL).HARNESS_RENDERER_ORIGIN, VITE_URL)
  }
})

test('the dev server offers phone access, which other builds leave off', () => {
  assert.equal(serverEnvironment('http://127.0.0.1:5183').HARNESS_PHONE_ACCESS, '1')
})

function launcherStopChild() {
  const source = readFileSync(new URL('./dev.js', import.meta.url), 'utf8')
  const functions = [
    'stopProcessTree',
    'processGroupExists',
    'stopProcessGroup',
    'waitForProcessGroupToExit',
    'stopChild',
  ].map((name) => {
    const found = source.match(new RegExp(`^(?:async )?function ${name}\\(.*?^}$`, 'ms'))?.[0]
    assert.ok(found, name)
    return found
  })
  return vm.runInNewContext(`${functions.join('\n')}\nstopChild`, {
    isWin: false,
    process,
    setTimeout,
  })
}

test(
  'stops what a killed child left running in its process group',
  { skip: process.platform === 'win32' && 'Windows has no process groups' },
  async () => {
    const script = `
      const { spawn } = require('node:child_process')
      const left = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
      left.once('spawn', () => console.log('ready'))
      setInterval(() => {}, 1000)
    `
    const child = spawn(process.execPath, ['-e', script], {
      detached: true,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const groupExists = () => {
      try {
        process.kill(-child.pid, 0)
        return true
      } catch (error) {
        return error?.code !== 'ESRCH'
      }
    }
    try {
      await new Promise((resolve) => child.stdout.once('data', resolve))
      const exited = new Promise((resolve) => child.once('exit', resolve))
      child.kill('SIGTERM')
      await exited
      assert.equal(groupExists(), true)
      await launcherStopChild()(child)
      assert.equal(groupExists(), false)
    } finally {
      if (groupExists()) process.kill(-child.pid, 'SIGKILL')
    }
  },
)

test('refuses unrelated listeners and generic Vite or tsx watchers', () => {
  for (const command of [
    'node unrelated.js',
    'node vite.js',
    'node tsx watch app.ts',
    `node unrelated.js ${root}/tools/scripts/dev.js`,
    `sh -c "node ${root}/tools/scripts/dev.js"`,
  ]) {
    const processes = snapshot(row(3, 1, command))
    assert.equal(previousRunTarget(3, processes, root), undefined)
    assert.throws(() => devStopTargets(listeners, processes, root), /not a verified dev stack/)
  }
})

test('recognizes this repository launcher but not the same filename in another repo', () => {
  const processes = snapshot(
    row(2, 1, `node ${root}/tools/scripts/dev.js`),
    row(3, 2, 'node vite.js'),
  )
  assert.deepEqual([...devStopTargets(listeners, processes, root)], [2])
  assert.equal(previousRunTarget(3, processes, '/work/other'), undefined)
})

test('recognizes a recorded relative launcher only while its process identity matches', () => {
  const launcher = row(2, 1, 'node tools/scripts/dev.js')
  const processes = snapshot(launcher, row(3, 2, 'node vite.js'))
  const owner = { ...launcher, root }
  assert.equal(previousRunTarget(3, processes, root, owner), 2)
  assert.equal(
    previousRunTarget(3, processes, root, { ...owner, started: 'another run' }),
    undefined,
  )
  assert.equal(previousRunTarget(3, processes, root, { ...owner, root: '/other' }), undefined)
})

test('recognizes quoted Windows launcher paths without trusting a path prefix', () => {
  const windowsRoot = 'C:\\Projects\\Taste Code'
  const processes = snapshot(
    row(2, 1, `"C:\\Program Files\\nodejs\\node.exe" "${windowsRoot}\\tools\\scripts\\dev.js"`),
    row(3, 2, 'node vite.js'),
  )
  assert.equal(previousRunTarget(3, processes, windowsRoot, undefined, 'win32'), 2)
  assert.equal(
    previousRunTarget(3, processes, `${windowsRoot} other`, undefined, 'win32'),
    undefined,
  )
})

test('validates every occupied port before returning any stop targets', () => {
  const processes = snapshot(
    row(2, 1, `node ${root}/tools/scripts/dev.js`),
    row(3, 2, 'node vite.js'),
    row(4, 1, 'node another-server.js'),
  )
  const mixed = new Map([...listeners, [4311, new Set([4])]])
  assert.throws(() => devStopTargets(mixed, processes, root), /PID 4.*no process was stopped/)
  // An agent working in the installed app reads this, and that app's server holds the port.
  assert.throws(() => devStopTargets(mixed, processes, root), /an agent leaves it alone/)
})

test('force stop permits only previously verified descendants with unchanged identities', () => {
  const processes = snapshot(
    row(2, 1, `node ${root}/tools/scripts/dev.js`),
    row(3, 2, 'node vite.js'),
    row(4, 1, 'node unrelated.js'),
  )
  const owned = descendantProcesses(new Set([2]), processes)
  assert.deepEqual([...owned.keys()], [2, 3])
  assert.deepEqual([...verifiedRemainingPids(listeners, processes, owned)], [3])
  const reusedPid = snapshot(row(3, 1, 'node vite.js', 'a new process'))
  assert.throws(() => verifiedRemainingPids(listeners, reusedPid, owned), /ownership changed/)
  assert.throws(
    () => verifiedRemainingPids(new Map([[5183, new Set([4])]]), processes, owned),
    /ownership changed/,
  )
})

test('malformed ancestor cycles do not hang ownership checks', () => {
  const processes = snapshot(row(3, 4, 'node vite.js'), row(4, 3, 'node other.js'))
  assert.equal(previousRunTarget(3, processes, root), undefined)
})

const netstat = (...rows) =>
  [
    '',
    'Active Connections',
    '',
    '  Proto  Local Address          Foreign Address        State           PID',
    ...rows,
  ].join('\r\n')

test('netstat listeners are found in English output', () => {
  const output = netstat(
    '  TCP    127.0.0.1:4311         0.0.0.0:0              LISTENING       4120',
    '  TCP    [::1]:5183             [::]:0                 LISTENING       5300',
    '  TCP    127.0.0.1:4311         127.0.0.1:52011        ESTABLISHED     4120',
    '  TCP    127.0.0.1:52011        127.0.0.1:4311         ESTABLISHED     7000',
  )
  assert.deepEqual(
    netstatListeners(output),
    new Map([
      [4311, new Set([4120])],
      [5183, new Set([5300])],
    ]),
  )
})

test('netstat listeners are found when the state column is localized', () => {
  const output = [
    '',
    'Aktive Verbindungen',
    '',
    '  Proto  Lokale Adresse         Remoteadresse          Status           PID',
    // German Windows prints ABHÖREN; the OEM code page can turn the umlaut into "?".
    '  TCP    127.0.0.1:4311         0.0.0.0:0              ABHÖREN         4120',
    '  TCP    0.0.0.0:5183           0.0.0.0:0              ABH?REN         5300',
    '  TCP    [::]:5183              [::]:0                 ABHÖREN         5300',
    '  TCP    127.0.0.1:4311         127.0.0.1:52011        HERGESTELLT     4120',
    '  TCP    127.0.0.1:52011        127.0.0.1:4311         WARTEND         0',
  ].join('\r\n')
  assert.deepEqual(
    netstatListeners(output),
    new Map([
      [4311, new Set([4120])],
      [5183, new Set([5300])],
    ]),
  )
})

test('a connected netstat row never counts as a listener, whatever its state text', () => {
  const output = netstat(
    '  TCP    127.0.0.1:52011        127.0.0.1:4311         LISTENING       7000',
  )
  assert.deepEqual(netstatListeners(output), new Map())
})

test(
  'netstat listeners include a live server on Windows',
  { skip: process.platform !== 'win32' && 'netstat.exe exists only on Windows' },
  async () => {
    const server = net.createServer()
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address()
      const { stdout } = await promisify(execFile)('netstat.exe', ['-ano', '-p', 'tcp'])
      assert.ok(netstatListeners(stdout).get(port)?.has(process.pid))
    } finally {
      server.close()
    }
  },
)
