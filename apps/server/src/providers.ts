import { ACP_CAPABILITIES } from '@harness/adapter-acp/capabilities'
import { ANTIGRAVITY_CAPABILITIES } from '@harness/adapter-antigravity/capabilities'
import { antigravityInstallCommand } from '@harness/adapter-antigravity/install'
import { CURSOR_CAPABILITIES } from '@harness/adapter-cursor/capabilities'
import { cursorInstallCommand } from '@harness/adapter-cursor/install'
import { OPENCODE_CAPABILITIES } from '@harness/adapter-opencode/capabilities'
import { PI_CAPABILITIES } from '@harness/adapter-pi/capabilities'
import { codexLoginStatus } from '@harness/adapter-codex/auth'
import { CLAUDE_CAPABILITIES } from '@harness/adapter-claude-code/capabilities'
import { CODEX_CAPABILITIES } from '@harness/adapter-codex/capabilities'
import { GROK_CAPABILITIES } from '@harness/adapter-grok/capabilities'
import { CODEX_UPDATES, codexInstallCommand } from '@harness/adapter-codex/updates'
import { CLAUDE_UPDATES, claudeInstallCommand } from '@harness/adapter-claude-code/updates'
import { GROK_UPDATES, grokInstallCommand } from '@harness/adapter-grok/updates'
import { missingForInstall, readableInstall, type CliUpdateSource } from '@harness/proc/updates'
import type {
  Capabilities,
  ProviderId,
  ProviderSetup,
  ProviderSourceShape,
  ProviderStatus,
} from '@harness/contracts'
import { refreshWindowsPath } from '@harness/proc/desktop-path'
import { refreshLoginPath } from '@harness/proc/login-path'
import { cliProbe, type CliVersionSnapshot } from './cli-probe.js'
import { PROVIDER_COMMANDS } from './provider-commands.js'
import { assertProviderOffered, providerOffered } from './provider-edition.js'

/**
 * What this machine can actually run.
 *
 * Detection is by looking for the binary and asking it its version. We never
 * inspect a credential file to decide whether someone is signed in — that is
 * the line in rules/security.md, and it is why `auth` is mostly `unknown` here.
 * A probe may declare a short sign-in check that reads its CLI's public output
 * (Codex does); every other provider is answered later by its account read.
 *
 * A provider we have not built stays in the list with a `problem` explaining
 * why. Silently omitting it would leave the user unable to tell "not supported"
 * from "not installed". A provider this build does not offer (provider-edition)
 * is left out entirely: for that build it does not exist.
 */

type Probe = {
  id: ProviderStatus['id']
  displayName: string
  command?: string
  capabilities?: ProviderStatus['capabilities']
  setup: ProviderSetup
  updater?: CliUpdateSource
  /** Interactive sign-in command, for providers whose login lives in their own CLI. */
  loginCommand?: string
  /**
   * A short sign-in check the scan runs for an installed CLI, from that CLI's
   * public output. Without one the scan reports `unknown` and the account read
   * decides later.
   */
  auth?: () => Promise<ProviderStatus['auth']>
  /**
   * False when the scan must never start the CLI to ask its version: finding
   * the binary is enough to call it installed, and the version stays unknown.
   */
  readsVersion?: false
  /** Set when the adapter does not exist yet, in words we can show the user. */
  unbuilt?: string
  /** What its chat sources must name. Absent means `DIRECT_SOURCE`. */
  source?: ProviderSourceShape
}

/** A CLI that answers for itself; a custom harness may stand in for it. */
const DIRECT_SOURCE: ProviderSourceShape = { agent: 'optional', connection: false, direct: true }
/** One integration over many agents, so the agent is what the user talks to. */
const ACP_SOURCE: ProviderSourceShape = { agent: 'required', connection: false, direct: false }

/** What a provider's sessions can do, as its adapter declares it before one runs. */
export function declaredCapabilities(provider: ProviderId): Capabilities | undefined {
  if (provider === 'acp') return ACP_CAPABILITIES
  return PROBES.find((entry) => entry.id === provider)?.capabilities
}

/**
 * The order here is the order `providers.list` reports, and the renderer
 * builds its catalog, first-run choice and update list from that answer.
 * Claude Code leads, then Codex and Grok, then the other CLIs. ACP is one
 * entry over many agents and `scanProviders` appends it after these.
 */
const PROBES: Probe[] = [
  {
    id: 'claude-code',
    updater: CLAUDE_UPDATES,
    displayName: 'Claude Code',
    command: PROVIDER_COMMANDS['claude-code'],
    capabilities: CLAUDE_CAPABILITIES,
    setup: {
      installUrl: 'https://code.claude.com/docs/en/getting-started',
      installCommand: claudeInstallCommand(),
      login: 'provider',
      loginOpensBrowser: true,
    },
    loginCommand: 'claude auth login',
  },
  {
    id: 'codex',
    updater: CODEX_UPDATES,
    displayName: 'Codex',
    command: PROVIDER_COMMANDS.codex,
    capabilities: CODEX_CAPABILITIES,
    setup: {
      installUrl: 'https://developers.openai.com/codex/cli',
      installCommand: codexInstallCommand(),
      login: 'provider',
      loginOpensBrowser: true,
    },
    loginCommand: 'codex login',
    auth: () => codexLoginStatus(),
  },
  {
    id: 'grok',
    updater: GROK_UPDATES,
    displayName: 'Grok',
    command: PROVIDER_COMMANDS.grok,
    capabilities: GROK_CAPABILITIES,
    setup: {
      installUrl: 'https://x.ai/cli',
      installCommand: grokInstallCommand(),
      login: 'provider',
      loginOpensBrowser: false,
    },
    // Device flow in the CLI's own terminal, same shape as `kimi login`.
    loginCommand: 'grok login',
  },
  {
    id: 'cursor',
    // Cursor's desktop app and agent became Grok Build on 30 Nov 2026 (grok.com/news/cursor-is-now-grok-build).
    displayName: 'Grok Build',
    command: PROVIDER_COMMANDS.cursor,
    capabilities: CURSOR_CAPABILITIES,
    // No version gate: cursor-agent updates itself to a new date-stamped build
    // every month, and a gate blocked each working one. A changed wire still
    // fails the turn, through the stream's ProtocolFrameError.
    setup: {
      installUrl: 'https://cursor.com/docs/cli/installation',
      installCommand: cursorInstallCommand(),
      login: 'app',
    },
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    command: PROVIDER_COMMANDS.opencode,
    capabilities: OPENCODE_CAPABILITIES,
    setup: {
      installUrl: 'https://opencode.ai/en/docs',
      installCommand: 'npm install -g opencode-ai',
      login: 'provider',
    },
    loginCommand: 'opencode auth login',
  },
  {
    id: 'antigravity',
    displayName: 'Antigravity',
    command: PROVIDER_COMMANDS.antigravity,
    capabilities: ANTIGRAVITY_CAPABILITIES,
    setup: {
      installUrl: 'https://antigravity.google/docs/cli',
      installCommand: antigravityInstallCommand(),
      login: 'provider',
    },
    // The installer does not sign in. agy's first interactive run asks for
    // the Google account; there is no login subcommand as of agy 1.4.0.
    loginCommand: 'agy',
    // Every agy start launches its language server and may launch its
    // self-updater, which replaces agy.exe in place. A scan that started it
    // for `--version` (12.8 s cold, minutes right after an update) and killed
    // it at the time limit could stop that updater mid-swap and leave no
    // binary behind. Finding agy is all the scan needs.
    readsVersion: false,
  },
  {
    id: 'pi',
    displayName: 'Pi',
    command: PROVIDER_COMMANDS.pi,
    capabilities: PI_CAPABILITIES,
    setup: {
      installUrl: 'https://github.com/badlogic/pi-mono/tree/main/packages/coding-agent',
      login: 'provider',
    },
    loginCommand: 'pi',
    // Every Pi chat runs through a named harness.
    source: { agent: 'required', connection: false, direct: true },
  },
]

/**
 * The machine, as far as this file is concerned.
 *
 * Injected so the reporting logic can be tested without a real PATH — the
 * interesting part is what we say about what we found, and that should not
 * depend on which agents happen to be installed on the machine running CI.
 */
export type SystemProbe = {
  isInstalled(command: string): Promise<boolean>
  version(command: string): Promise<string | undefined>
  auth(provider: ProviderStatus['id']): Promise<ProviderStatus['auth']>
  acpAgents(): Promise<Array<{ name: string; installed: boolean }>>
  /** Pick up PATH changes made since launch, such as an installer's new folder. */
  refreshPath?(): Promise<void>
}

/**
 * The model catalog waits for providers.list, so a listing waits only briefly
 * for a `--version` read; a slow one finishes in the background and the next
 * listing reports it.
 */
const LISTING_VERSION_WAIT_MS = 250
/**
 * The same bound for a sign-in check. `codex login status` took 2.9-11.3 s on
 * a busy machine, and Send waited for all of it. A check that is still running
 * reports its last answer, or `unknown`, which the account read settles.
 */
const LISTING_AUTH_WAIT_MS = 250

type AuthStatus = ProviderStatus['auth']

/** Where the install-time sign-in checks' last answers are kept for the next launch. */
export type SignInCheckSnapshot = {
  read(): string | undefined
  write(value: string): void
}

/**
 * Install-time sign-in checks that answer a listing within `waitMs`. A check
 * that takes longer goes on, and a later listing gets its answer; one check
 * per provider runs at a time.
 *
 * With a snapshot, each check's last answer is kept for the next launch,
 * whose first listing answers with it at once while the check runs behind
 * it: that listing is what the app waits for before it asks anything else.
 * The account read (`auth.status`) stays what decides whether a chat can run.
 */
export class SignInChecks {
  #checks = new Map<
    ProviderStatus['id'],
    {
      last?: AuthStatus | undefined
      running?: Promise<AuthStatus> | undefined
      /** `last` came from the last launch and no check has answered since. */
      kept?: boolean
    }
  >()
  #snapshot: SignInCheckSnapshot | undefined

  constructor(
    private readonly check: (provider: ProviderStatus['id']) => Promise<AuthStatus>,
    private readonly waitMs: number,
  ) {}

  keepIn(snapshot: SignInCheckSnapshot): void {
    this.#snapshot = snapshot
    let raw: string | undefined
    try {
      raw = snapshot.read()
    } catch {
      return
    }
    for (const [provider, last] of parseKeptSignIns(raw)) {
      if (!this.#checks.has(provider)) this.#checks.set(provider, { last, kept: true })
    }
  }

  read(provider: ProviderStatus['id']): Promise<AuthStatus> {
    let entry = this.#checks.get(provider)
    if (!entry) {
      entry = {}
      this.#checks.set(provider, entry)
    }
    const current = entry
    if (!current.running) {
      // Kept from the last launch, the answer goes out first: the check starts
      // its CLI on this turn otherwise, ahead of the listing that waits for it.
      const keptAnswer = current.kept && current.last !== undefined
      const checking = keptAnswer
        ? new Promise<void>((resolve) => setImmediate(resolve)).then(() => this.check(provider))
        : this.check(provider)
      const running = checking.then(
        (value) => value,
        (): AuthStatus => 'unknown',
      )
      current.running = running
      void running.then((value) => {
        current.last = value
        current.kept = false
        if (current.running === running) current.running = undefined
        if (value !== 'unknown') this.#keep()
      })
    }
    const running = current.running
    if (current.kept && current.last !== undefined) return Promise.resolve(current.last)
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(current.last ?? 'unknown'), this.waitMs)
      void running.then((value) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
  }

  #keep(): void {
    if (!this.#snapshot) return
    const signIns: Record<string, AuthStatus> = {}
    for (const [provider, { last }] of this.#checks) {
      if (last !== undefined && last !== 'unknown') signIns[provider] = last
    }
    try {
      this.#snapshot.write(JSON.stringify({ version: 1, signIns }))
    } catch {
      // The next launch's first listing waits for the check, as before.
    }
  }
}

function parseKeptSignIns(raw: string | undefined): Map<ProviderStatus['id'], AuthStatus> {
  const kept = new Map<ProviderStatus['id'], AuthStatus>()
  if (!raw) return kept
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return kept
  }
  if (typeof parsed !== 'object' || parsed === null) return kept
  const { version, signIns } = parsed as { version?: unknown; signIns?: unknown }
  if (version !== 1 || typeof signIns !== 'object' || signIns === null) return kept
  for (const [provider, last] of Object.entries(signIns)) {
    const probe = PROBES.find((entry) => entry.id === provider)
    if (probe && (last === 'authenticated' || last === 'unauthenticated')) kept.set(probe.id, last)
  }
  return kept
}

const signInChecks = new SignInChecks((provider) => installTimeAuth(provider), LISTING_AUTH_WAIT_MS)

/**
 * Keeps what the launch scan reads (CLI versions, install-time sign-in
 * checks) for the next launch, whose first listing answers from it at once.
 */
export function keepScanIn(snapshots: {
  versions: CliVersionSnapshot
  signIns: SignInCheckSnapshot
}): void {
  cliProbe.keepVersionsIn(snapshots.versions)
  signInChecks.keepIn(snapshots.signIns)
}

const REAL_SYSTEM: SystemProbe = {
  isInstalled: (command) => cliProbe.installed(command),
  version: (command) => cliProbe.version(command, { waitMs: LISTING_VERSION_WAIT_MS }),
  acpAgents: async () => (await import('@harness/adapter-acp/agents')).detectAgents(),
  refreshPath: async () => {
    await Promise.all([refreshWindowsPath(), refreshLoginPath()])
  },
  auth: (provider) => signInChecks.read(provider),
}

/**
 * The binary a provider's own model lists come from, so a list saved for one
 * CLI build is not shown for another. Undefined when it cannot be named.
 */
export function providerBinary(provider: ProviderStatus['id']): Promise<string | undefined> {
  const entry = PROBES.find((probe) => probe.id === provider)
  if (!entry?.command) return Promise.resolve(undefined)
  return cliProbe.binary(entry.command, { readsVersion: entry.readsVersion !== false })
}

/**
 * Whether a provider's own CLI is on this computer: a look at the PATH that starts
 * nothing. True for one that has no CLI of its own to look for.
 */
export async function providerInstalled(provider: ProviderStatus['id']): Promise<boolean> {
  const command = PROBES.find((probe) => probe.id === provider)?.command
  return !command || cliProbe.installed(command).catch(() => true)
}

/** The standalone worker lists direct CLIs on PATH. It never has to log in or
 * start a provider to answer the first pairing request. */
export async function headlessProviders() {
  const found = await Promise.all(
    PROBES.map(async (entry) => {
      if (
        !entry.command ||
        !providerOffered(entry.id) ||
        !entry.capabilities?.approvals ||
        !(entry.source ?? DIRECT_SOURCE).direct
      )
        return []
      return (await cliProbe.installed(entry.command).catch(() => false))
        ? [{ id: entry.id, name: entry.displayName }]
        : []
    }),
  )
  return found.flat()
}

/** The sign-in check a provider's probe declares, or `unknown` when it has none. */
export function installTimeAuth(provider: ProviderStatus['id']): Promise<ProviderStatus['auth']> {
  return PROBES.find((entry) => entry.id === provider)?.auth?.() ?? Promise.resolve('unknown')
}

export function providerUpdateSources() {
  return PROBES.flatMap((entry) =>
    entry.updater
      ? [{ provider: entry.id, displayName: entry.displayName, updater: entry.updater }]
      : [],
  )
}

/**
 * The install command for a provider or ACP agent, from the tables above and
 * nowhere else. The renderer names a target; it never sends command text —
 * that is what keeps `providers.install` from being a remote shell.
 */
export async function installCommandFor(
  provider: ProviderStatus['id'],
  agent?: string,
): Promise<string> {
  assertProviderOffered(provider)
  const target =
    provider === 'acp'
      ? await (async () => {
          const { findAgentSpec } = await import('@harness/adapter-acp/agents')
          const spec = agent ? findAgentSpec(agent) : undefined
          return spec ? { name: spec.name, setup: spec.setup } : undefined
        })()
      : (() => {
          const entry = PROBES.find((candidate) => candidate.id === provider)
          return entry ? { name: entry.displayName, setup: entry.setup } : undefined
        })()
  if (!target) throw new Error(`unknown install target: ${agent ?? provider}`)
  if (!target.setup.installCommand) {
    throw new Error(`${target.name} has no scripted install; use its setup page`)
  }
  return target.setup.installCommand
}

/**
 * The interactive sign-in command for a provider whose login lives in its own
 * CLI (`setup.login === 'provider'`). Same boundary as `installCommandFor`:
 * the renderer names a target and the command comes from these tables only.
 * An ACP agent signs in through its own login command where it has one, and
 * otherwise inside its ordinary interactive CLI, so the launch is the bare
 * binary; direct providers name an explicit login command.
 */
export async function launchCommandFor(
  provider: ProviderStatus['id'],
  agent?: string,
): Promise<string> {
  assertProviderOffered(provider)
  if (provider === 'acp') {
    const { findAgentSpec } = await import('@harness/adapter-acp/agents')
    const spec = agent ? findAgentSpec(agent) : undefined
    if (!spec) throw new Error(`unknown launch target: ${agent ?? provider}`)
    if (spec.setup.login !== 'provider') {
      throw new Error(`${spec.name} signs in through the app, not its own CLI`)
    }
    return [spec.loginCommand ?? spec.command, ...(spec.loginArgs ?? [])].join(' ')
  }
  const entry = PROBES.find((candidate) => candidate.id === provider)
  if (!entry) throw new Error(`unknown launch target: ${provider}`)
  if (entry.setup.login !== 'provider' || !entry.loginCommand) {
    throw new Error(`${entry.displayName} signs in through the app, not its own CLI`)
  }
  return entry.loginCommand
}

/**
 * The command line that opens a provider's own limit-reset dialog, from what its adapter
 * declares (`Capabilities.limitResetCommand`); refused for a provider that declares none.
 */
export function limitResetCommandFor(provider: ProviderStatus['id']): string {
  assertProviderOffered(provider)
  const entry = PROBES.find((candidate) => candidate.id === provider)
  const reset = entry?.capabilities?.limitResetCommand
  if (!entry?.command || !reset)
    throw new Error(`${entry?.displayName ?? provider} has no limit reset of its own.`)
  return [entry.command, ...reset.args].join(' ')
}

const providerDetections = new WeakMap<SystemProbe, Promise<ProviderStatus[]>>()
/** Systems that answered their first listing, the one the app makes at launch. */
const launchListed = new WeakSet<SystemProbe>()

/**
 * Start one provider scan before the renderer asks for it, so the version
 * reads it needs are under way. The first listing joins it while it runs.
 */
export function prewarmProviders(system: SystemProbe = REAL_SYSTEM): Promise<ProviderStatus[]> {
  return scanProviders(system, false)
}

/**
 * Every listing scans again, so installs and sign-ins show up. The scan is
 * cheap: lookups run in process and versions come from the shared probe.
 *
 * The first listing uses the PATH this server started with, which is what
 * Windows gave it a moment ago; reading the registry (two `reg.exe` runs,
 * 0.2-3.7 s on a busy machine) only delayed Send at launch. Every later
 * listing, from a focus re-check or "Check again", reads it first, because
 * that is how a CLI installed while the app runs becomes visible.
 */
export function detectProviders(system: SystemProbe = REAL_SYSTEM): Promise<ProviderStatus[]> {
  const refreshPath = launchListed.has(system)
  launchListed.add(system)
  return scanProviders(system, refreshPath)
}

function scanProviders(system: SystemProbe, refreshPath: boolean): Promise<ProviderStatus[]> {
  const current = providerDetections.get(system)
  if (current) return current

  const scan = () =>
    Promise.all([
      Promise.all(
        PROBES.filter((entry) => providerOffered(entry.id)).map((entry) => probe(entry, system)),
      ),
      providerOffered('acp') ? acpStatus(system) : undefined,
    ])
  const pathRefresh = refreshPath ? system.refreshPath?.() : undefined
  const detection = (pathRefresh ? pathRefresh.then(scan) : scan()).then(([direct, acp]) =>
    acp ? [...direct, acp] : direct,
  )
  providerDetections.set(system, detection)
  const clear = () => {
    if (providerDetections.get(system) === detection) providerDetections.delete(system)
  }
  void detection.then(clear, clear)
  return detection
}

/** A setup as it is listed: its install command also in the words of its maker's page. */
export const listedSetup = (setup: ProviderSetup): ProviderSetup =>
  setup.installCommand ? { ...setup, installLine: readableInstall(setup.installCommand) } : setup

async function probe(entry: Probe, system: SystemProbe): Promise<ProviderStatus> {
  const source = entry.source ?? DIRECT_SOURCE
  if (!entry.command) {
    return {
      id: entry.id,
      displayName: entry.displayName,
      installed: false,
      auth: 'unknown',
      setup: listedSetup(entry.setup),
      source,
      ...(entry.unbuilt ? { problem: entry.unbuilt } : {}),
    }
  }

  const installed = await system.isInstalled(entry.command)
  if (!installed) {
    const needs = await missingForInstall(entry.setup.installCommand, system.isInstalled)
    return {
      id: entry.id,
      displayName: entry.displayName,
      installed: false,
      auth: 'unknown',
      setup: { ...listedSetup(entry.setup), ...(needs ? { installNeeds: needs } : {}) },
      source,
      problem: `${entry.command} is not on PATH`,
    }
  }

  const [version, auth] = await Promise.all([
    entry.readsVersion === false ? undefined : system.version(entry.command),
    system.auth(entry.id),
  ])
  return {
    id: entry.id,
    displayName: entry.displayName,
    installed: true,
    auth,
    setup: listedSetup(entry.setup),
    source,
    ...(version ? { version } : {}),
    ...(entry.capabilities ? { capabilities: entry.capabilities } : {}),
  }
}

/**
 * ACP is one integration over many agents, so "installed" means at least one
 * of them is present, and the names of those go in the version field — there is
 * no single binary whose version would mean anything here.
 */
async function acpStatus(system: SystemProbe): Promise<ProviderStatus> {
  const agents = await system.acpAgents()
  const present = agents.filter((agent) => agent.installed)

  return {
    id: 'acp',
    displayName: 'ACP agents',
    installed: present.length > 0,
    auth: 'unknown',
    source: ACP_SOURCE,
    ...(present.length > 0
      ? { version: present.map((agent) => agent.name).join(', '), capabilities: ACP_CAPABILITIES }
      : { problem: 'No ACP agent found on PATH' }),
  }
}
