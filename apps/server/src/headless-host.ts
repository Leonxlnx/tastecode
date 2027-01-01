/** The standalone worker has its own data folder and no desktop control server. */
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { existsSync } from 'node:fs'
import { mkdtemp, rename, rm } from 'node:fs/promises'
import { runGit } from '@harness/proc/git'
import {
  disableOwnedProcessTracking,
  enableOwnedProcessTracking,
  reapOrphanedProcessesSync,
  spawnOwned,
} from '@harness/proc/kill'
import { surviveClosedOutput } from '@harness/proc/output'
import { acquireDataLease } from './data-lease.js'
import { DeviceLinkError } from './device-link.js'
import { deviceHead } from './device-snapshot.js'
import { executeDeviceRecipe } from './device-execute.js'
import { FleetService } from './fleet.js'
import { askHostControl, listenHostControl, type HostCommand } from './headless-control.js'
import {
  hostFolder,
  hostKeys,
  HostProfileError,
  parseHostStart,
  prepareHostFolder,
  readHostConfig,
  saveHostConfig,
} from './headless-profile.js'
import { hideConsolesOfAgents } from './hidden-consoles.js'
import { Orchestrator } from './orchestrator.js'
import { takeEdition } from './provider-edition.js'
import { KEEP_DROPPED_ENV } from './run-keep.js'
import { headlessProviders } from './providers.js'
import { Store } from './store.js'

const trust =
  'A paired desktop can run programs as this user. Pair only your own trusted computers.'

function localCommand(command: string, args: string[]): HostCommand {
  if (command === 'revoke' && args.length === 1 && args[0]) return { op: 'revoke', id: args[0] }
  if ((command === 'invite' || command === 'status' || command === 'stop') && !args.length)
    return { op: command }
  throw new Error('See syntax-host --help for the command and its arguments.')
}

/** The parent keeps the IPC channel only through startup, so it can report a
 * failed bind and show an invitation without writing it to a service log. */
async function background(args: string[]) {
  const cli = fileURLToPath(new URL('./cli.js', import.meta.url))
  const child = spawnOwned(process.execPath, [cli, 'devices', 'start', ...args], {
    runsPastExit: true,
    ownProgram: true,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, SYNTAX_HOST_INTERACTIVE: process.stdout.isTTY ? '1' : '0' },
  })
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error('Host startup timed out. Run without --background to check the setup.'))
      }, 60000)
      child.once('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.once('exit', () => {
        clearTimeout(timer)
        reject(
          new Error('Host stopped during startup. Run without --background to check the setup.'),
        )
      })
      child.once('message', (message) => {
        clearTimeout(timer)
        if (typeof message !== 'string') return reject(new Error('Invalid host response.'))
        if (message.startsWith('error:')) return reject(new Error(message.slice(6)))
        process.stdout.write(message)
        resolve()
      })
    })
  } finally {
    if (child.connected) child.disconnect()
    child.unref()
  }
}

export async function runStandalone(command: string, args: string[]) {
  surviveClosedOutput()
  const folder = hostFolder(process.env)
  if (command !== 'start') {
    const request = localCommand(command, args)
    prepareHostFolder(folder)
    process.stdout.write((await askHostControl(folder, request)) + '\n')
    return
  }
  if (!args.includes('--allow-control'))
    throw new Error(trust + ' To allow this, use syntax-host start --allow-control.')
  if (args.includes('--background')) {
    if (args.indexOf('--background') !== args.lastIndexOf('--background'))
      throw new Error('Give --background once.')
    return background(args.filter((arg) => arg !== '--background'))
  }
  const interactive = process.stdout.isTTY || process.env['SYNTAX_HOST_INTERACTIVE'] === '1'
  delete process.env['SYNTAX_HOST_INTERACTIVE']
  process.env['HARNESS_DATA_DIR'] = folder
  takeEdition(process.env)
  // Provider diagnostics can contain prompts or paths. Leave only CLI messages on the terminal.
  for (const name of ['debug', 'error', 'info', 'log', 'warn'] as const)
    console[name] = () => undefined
  try {
    await serve(folder, args, interactive)
  } catch (error) {
    const reason =
      error instanceof HostProfileError || error instanceof DeviceLinkError
        ? error.message
        : 'Could not start the host. Check the data folder and project permissions.'
    if (process.send && process.connected) process.send('error:' + reason)
    else process.stderr.write('[syntax-host] ' + reason + '\n')
    process.exitCode = 1
  }
}

/** Starting in a home directory must never initialize or share the directory
 * itself. A bare machine gets a private, empty base for one-off tasks. */
async function firstProject(folder: string, cwd: string) {
  for (let here = cwd; ; here = path.dirname(here)) {
    if (existsSync(path.join(here, '.git'))) return cwd
    if (here === path.dirname(here)) break
  }
  const workspace = path.join(folder, 'Workspace')
  if (existsSync(workspace))
    throw new HostProfileError(
      'Choose the existing workspace explicitly with --project ' + workspace,
    )
  const temporary = await mkdtemp(path.join(folder, '.new-'))
  const opts = {
    cwd: temporary,
    env: Object.fromEntries(KEEP_DROPPED_ENV.map((name) => [name, undefined])),
  }
  try {
    await runGit(['init', '--quiet', '--template='], opts)
    await runGit(
      [
        '-c',
        'user.name=Syntax',
        '-c',
        'user.email=host@localhost.invalid',
        'commit',
        '--quiet',
        '--allow-empty',
        '--no-gpg-sign',
        '-m',
        'Empty workspace',
      ],
      opts,
    )
    await rename(temporary, workspace)
    return workspace
  } catch {
    await rm(temporary, { recursive: true, force: true })
    throw new HostProfileError(
      'Could not create an empty workspace. Check that Git is installed and the host folder is writable.',
    )
  }
}

async function serve(folder: string, args: string[], interactive: boolean) {
  prepareHostFolder(folder)
  const database = path.join(folder, 'worker.sqlite')
  const release = (() => {
    try {
      return acquireDataLease(database)
    } catch {
      throw new HostProfileError(
        'Cannot lock the host profile. Check syntax-host status and folder permissions.',
      )
    }
  })()
  let store: Store | undefined
  let orchestrator: Orchestrator | undefined
  let fleet: FleetService | undefined
  let closeControl: (() => Promise<void>) | undefined
  let shutdown!: () => void
  const stopped = new Promise<void>((resolve) => {
    shutdown = resolve
  })
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const signal of signals) process.on(signal, shutdown)
  try {
    const saved = readHostConfig(folder)
    const { config, invite, allowControl } = parseHostStart(args, saved)
    if (!allowControl) throw new HostProfileError(trust)
    if (!saved && !args.includes('--project'))
      config.projects = [await firstProject(folder, config.projects[0]!)]
    const projects = config.projects.map((project, i) => {
      const name = path.basename(project) || 'Project'
      const duplicate = config.projects.some((other, j) => i !== j && path.basename(other) === name)
      return { path: project, name: (duplicate ? `${i + 1} · ${name}` : name).slice(0, 90) }
    })
    for (const project of projects) {
      try {
        await deviceHead(project.path)
      } catch {
        throw new HostProfileError(
          'Choose a Git checkout with a commit using --project. Check Git and the folder ' +
            project.path,
        )
      }
    }
    reapOrphanedProcessesSync(folder)
    enableOwnedProcessTracking(folder)
    hideConsolesOfAgents(folder)
    // Keep an agent runtime entirely out of a check-only installation until first use.
    const providers = await headlessProviders()
    const worker = new FleetService({
      file: path.join(folder, 'worker-fleet.sqlite'),
      name: config.name,
      projects: () => projects,
      workerOnly: true,
      headless: { providers },
      keys: hostKeys(folder),
      changed() {},
      execute: async (job) => {
        if (job.recipe.kind === 'check') {
          const { runDeviceCheck } = await import('./device-execute-check.js')
          return runDeviceCheck({ ...job, recipe: job.recipe })
        }
        const { provider } = job.recipe
        if (!providers.some((entry) => entry.id === provider))
          throw new Error(
            'This agent is unavailable on the host. Install and sign in there, then restart the host.',
          )
        store ??= new Store(database)
        orchestrator ??= new Orchestrator(store, { onEvent() {}, onLog() {}, onLogin() {} })
        return executeDeviceRecipe({ ...job, orchestrator, store, unattended: true })
      },
    })
    fleet = worker
    await worker.start(config)
    saveHostConfig(folder, config)
    const makeInvite = async () => {
      const { code } = await worker.act({ op: 'invite' })
      if (!code) throw new Error('Invite could not be created.')
      return code
    }
    const status = () => {
      const { peers, jobs, auto, addresses, port } = worker.status()
      const at = auto ? addresses.join(', ') || 'no network' : config.address
      return [
        `${config.name} is hosting on ${at} port ${port}.`,
        'Projects: ' + projects.map((project) => project.name).join(', '),
        'Installed agents: ' + (providers.map((p) => p.name).join(', ') || 'none'),
        'Paired desktops: ' + peers.length,
        ...peers.map((p) => `${p.id}  ${p.name}`),
        ...jobs.slice(0, 8).map((job) => `${job.kind}  ${job.state}  ${job.peerName}`),
      ].join('\n')
    }
    closeControl = await listenHostControl(folder, async (request) => {
      switch (request.op) {
        case 'status':
          return status()
        case 'invite':
          return makeInvite()
        case 'revoke':
          if (!worker.status().peers.some((p) => p.id === request.id))
            return 'No desktop with that ID.'
          await worker.act({ op: 'forget', peerId: request.id })
          return 'Desktop removed.'
        case 'stop':
          setImmediate(shutdown)
          return 'Stopping Syntax host.'
      }
    })
    const banner = [status(), trust]
    if (config.projects.includes(path.join(folder, 'Workspace')))
      banner.push(
        'Using the private empty workspace. Restart with --project <folder> to work on an existing Git project.',
      )
    if (config.address.startsWith('127.') || config.address === '::1')
      banner.push(
        'This address is local only. For a second computer, restart with --listen and a private IP.',
      )
    if (config.auto && worker.status().addresses.length === 0)
      banner.push('No network yet. This host is reached as soon as there is one.')
    else if (invite || (interactive && worker.status().peers.length === 0)) {
      banner.push(
        'Paste this one-time code in Settings > Devices, under Enter a code from another computer, within 10 minutes.',
        await makeInvite(),
      )
    } else banner.push('Run syntax-host invite to link a desktop.')
    banner.push('Use syntax-host stop to stop this host.')
    const message = banner.join('\n') + '\n'
    if (process.send && process.connected) process.send(message)
    else process.stdout.write(message)
    await stopped
  } finally {
    try {
      await closeControl?.()
      await fleet?.close()
      await orchestrator?.disposeAll()
      store?.close()
    } finally {
      for (const signal of signals) process.off(signal, shutdown)
      disableOwnedProcessTracking()
      release()
    }
  }
}
