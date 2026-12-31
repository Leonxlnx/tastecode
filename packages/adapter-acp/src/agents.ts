import type { Model, ProviderSetup } from '@harness/contracts'
import { isInstalled, spawnCli } from '@harness/proc/cli'
import { killTree } from '@harness/proc/kill'
import { missingForInstall, vendorInstallCommand } from '@harness/proc/updates'
import { z } from 'zod'
import { kimiCredentialFile } from './kimi-auth.js'

/** Set up through the agent's own CLI: install with `installCommand`, then sign in there. */
function cliSetup(
  installUrl: string,
  installCommand: string | undefined,
  loginOpensBrowser?: boolean,
): ProviderSetup {
  return {
    installUrl,
    ...(installCommand ? { installCommand } : {}),
    login: 'provider',
    ...(loginOpensBrowser === undefined ? {} : { loginOpensBrowser }),
  }
}

/** The vendor's install script; without a Windows one, Windows gets the setup guide. */
function scriptInstall(
  urls: { posix: string; windows?: string },
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform === 'win32' && !urls.windows) return undefined
  return vendorInstallCommand({ posix: urls.posix, windows: urls.windows ?? urls.posix }, platform)
}

/** Where GitLab keeps its CLI's install scripts, by their ending. */
const GITLAB_DUO_SCRIPTS =
  'https://gitlab.com/gitlab-org/editor-extensions/gitlab-lsp/-/raw/main/packages/cli/app/scripts/install_duo_cli'

const KimiModelsSchema = z.object({
  models: z
    .record(
      z.string(),
      z.object({
        displayName: z.string().optional(),
        supportEfforts: z.array(z.string()).optional(),
        defaultEffort: z.string().optional(),
      }),
    )
    .default({}),
})

/**
 * Agents we know how to launch in ACP mode.
 *
 * This is a list of launch commands, not a list of integrations. Every entry
 * goes through the same adapter — that is the entire argument for supporting
 * ACP at all. Adding an agent is a row here.
 *
 * `verified` marks the ones whose frames were actually captured and read while
 * writing the adapter. The rest are launched on the strength of their own
 * documentation, so they are offered but labelled honestly rather than
 * presented as tested.
 */

export type AcpAgentSpec = {
  id: string
  name: string
  /** Executable, resolved on PATH. May be an npm shim on Windows. */
  command: string
  args: string[]
  /** True when frames from this agent were captured and read by us. */
  verified: boolean
  /** Wire version captured while verifying this agent. */
  supportedVersion?: string
  /** Shown when the binary is missing, so the user knows what to install. */
  install?: string
  setup: ProviderSetup
  /** Why sign-in or use is impaired right now, in words shown to the user. */
  problem?: string
  /** ACP config option used to select a model after creating a session. */
  modelConfigId?: string
  /**
   * No longer offered anywhere in the product. The spec itself must remain:
   * resuming a persisted session still needs the launch command, and deleting
   * the row would turn old threads into a crash instead of a session.
   */
  retired?: boolean
  /**
   * File whose existence marks a completed provider login: a path relative to
   * the user's home directory, or a function of the home directory and the
   * environment when the CLI's configuration decides where the login lands.
   * Existence only — the content is the provider's credential and is never
   * read. Absent when the CLI gives us no way to tell, in which case sign-in
   * state stays unknown.
   */
  credentialProbe?: string | ((home: string, env: NodeJS.ProcessEnv) => string)
  /** The systems its maker has it for; absent: Windows, macOS and Linux. */
  platforms?: readonly NodeJS.Platform[]
  /** Set for the agent alone, for one that speaks ACP only when asked this way too. */
  env?: Readonly<Record<string, string>>
  /** Who makes the agent, as the vendor names itself. Shown in the library. */
  maker?: string
  /** The CLI's own sign-in command; without one, its first interactive run signs in. */
  loginArgs?: string[]
  /** The program those are given to, for an agent whose sign-in is another program's than `command`. */
  loginCommand?: string
  /** The CLI's own sign-out command. */
  logoutArgs?: string[]
  /**
   * A sign-in check from the CLI's public output: `args` runs it and
   * `signedIn` matches what it prints once someone is signed in.
   */
  authStatus?: { args: string[]; signedIn: RegExp }
  /**
   * The agent names its models on a new session (session-models.ts), and its
   * sign-in shows there too: an agent that is not signed in refuses the
   * session. Used when the CLI has no cheaper check.
   */
  sessionModels?: boolean
}

export const ACP_AGENTS: AcpAgentSpec[] = [
  // The library: popular agents from the ACP registry
  // (agentclientprotocol.com/get-started/agents) whose own CLI speaks ACP.
  // Agents that are already providers of their own (Claude Code, Codex, Grok,
  // Cursor, OpenCode, Antigravity, Pi) are not repeated here, and neither are
  // registry entries that wrap one of those. Launch arguments follow the
  // registry; install and sign-in follow each vendor's own docs. One without an
  // `installCommand` takes steps a single command does not cover, so it gets
  // its guide. Read again against the registry and the vendors' pages on
  // 2026-12-31.
  {
    id: 'devin',
    name: 'Devin',
    maker: 'Cognition',
    command: 'devin',
    args: ['acp'],
    // Initialize and session/new captured from devin 3000.11.3 on 2026-10-19.
    verified: true,
    authStatus: { args: ['auth', 'status'], signedIn: /^Logged in\b/m },
    loginArgs: ['auth', 'login'],
    logoutArgs: ['auth', 'logout'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.devin.ai/cli',
      scriptInstall({
        posix: 'https://cli.devin.ai/install.sh',
        windows: 'https://static.devin.ai/cli/setup.ps1',
      }),
      true,
    ),
  },
  {
    id: 'copilot',
    name: 'GitHub Copilot',
    maker: 'GitHub',
    command: 'copilot',
    args: ['--acp'],
    // Initialize captured from copilot 1.0.100 on 2026-10-19; session/new
    // answered auth_required (-32000) while signed out.
    verified: true,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli',
      'npm install -g @github/copilot',
      true,
    ),
  },
  {
    id: 'droid',
    name: 'Droid',
    maker: 'Factory',
    command: 'droid',
    args: ['exec', '--output-format', 'acp-daemon'],
    // Initialize captured from droid 1.42.0 on 2026-12-30; its session/new
    // answered auth_required (-32000) while signed out, which is the sign-in
    // check. Its login lives in the keychain, so no file says more.
    verified: true,
    sessionModels: true,
    setup: cliSetup(
      'https://docs.factory.com/droid-cli/quickstart',
      scriptInstall({
        posix: 'https://app.factory.ai/cli',
        windows: 'https://app.factory.ai/cli/windows',
      }),
      true,
    ),
  },
  {
    id: 'cline',
    name: 'Cline',
    maker: 'Cline',
    command: 'cline',
    args: ['--acp'],
    verified: false,
    loginArgs: ['auth'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.cline.bot/getting-started/installing-cline',
      'npm install -g cline',
      true,
    ),
  },
  {
    id: 'goose',
    name: 'goose',
    maker: 'Block',
    command: 'goose',
    args: ['acp'],
    verified: false,
    // goose has no account; `configure` picks the model provider and key.
    loginArgs: ['configure'],
    sessionModels: true,
    setup: cliSetup(
      'https://goose-docs.ai/docs/getting-started/installation',
      // Windows takes a two-step PowerShell download, so it gets the guide.
      scriptInstall({
        posix: 'https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh',
      }),
    ),
  },
  {
    id: 'junie',
    name: 'Junie',
    maker: 'JetBrains',
    command: 'junie',
    args: ['--acp=true'],
    verified: false,
    // No login command: the first interactive run offers the JetBrains login.
    sessionModels: true,
    setup: cliSetup(
      'https://junie.jetbrains.com/docs/junie-cli.html',
      scriptInstall({
        posix: 'https://junie.jetbrains.com/install.sh',
        windows: 'https://junie.jetbrains.com/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'auggie',
    name: 'Auggie',
    maker: 'Augment Code',
    command: 'auggie',
    args: ['--acp'],
    // Initialize captured from auggie 0.36.0 on 2026-10-19; session/new
    // answered auth_required (-32000) while signed out.
    verified: true,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.augmentcode.com/cli/setup-auggie/install-auggie-cli',
      'npm install -g @augmentcode/auggie',
      true,
    ),
  },
  {
    id: 'vibe',
    name: 'Mistral Vibe',
    maker: 'Mistral AI',
    // `vibe` is the interactive CLI; the same package installs this server.
    command: 'vibe-acp',
    args: [],
    // Initialize and session/new captured from vibe-acp 2.7.2 on 2026-10-19.
    // It advertises no auth methods: its key lives in the keyring or env.
    verified: true,
    // `vibe-acp --setup` runs the same key setup as `vibe --setup`.
    loginArgs: ['--setup'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.mistral.ai/vibe/code/cli',
      // Windows installs uv first and then the tool; that is the guide's job.
      scriptInstall({ posix: 'https://mistral.ai/vibe/install.sh' }),
    ),
  },
  {
    id: 'kilo',
    name: 'Kilo',
    maker: 'Kilo Code',
    command: 'kilo',
    args: ['acp'],
    // Initialize, session/new and a first message captured from kilo 7.11.3 on
    // 2026-12-30: it opens sessions without a login, on its free models. (7.3
    // never answered initialize.)
    verified: true,
    loginArgs: ['auth', 'login'],
    sessionModels: true,
    setup: cliSetup(
      'https://kilo.ai/docs/code-with-ai/platforms/cli',
      'npm install -g @kilocode/cli',
      true,
    ),
  },
  {
    id: 'qoder',
    name: 'Qoder',
    maker: 'Qoder',
    command: 'qoder',
    args: ['--acp'],
    // Initialize captured from qoder 1.2.7 on 2026-12-30; session/new
    // answered auth_required (-32000) while signed out.
    verified: true,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.qoder.com/cli/installation',
      scriptInstall({
        posix: 'https://qoder.com/install',
        windows: 'https://qoder.com/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'codebuddy',
    name: 'CodeBuddy',
    maker: 'Tencent',
    command: 'codebuddy',
    args: ['--acp'],
    // Initialize captured from codebuddy on 2026-10-19 (it names no version);
    // session/new answered auth_required (-32000) while signed out.
    verified: true,
    // No login command: the first interactive run picks a site and signs in.
    sessionModels: true,
    setup: cliSetup(
      'https://www.codebuddy.ai/docs/cli/installation',
      'npm install -g @tencent-ai/codebuddy-code',
      true,
    ),
  },
  {
    id: 'kimi',
    // The Kimi CLI of before is archived; Kimi Code took its command and its place.
    name: 'Kimi Code',
    maker: 'Moonshot AI',
    command: 'kimi',
    args: ['acp'],
    verified: true,
    supportedVersion: '0.29',
    modelConfigId: 'model',
    // kimi-code 0.29.1 has no auth-status command (`kimi --help` offers only
    // login/provider/doctor), and the ACP initialize response advertises auth
    // *methods* regardless of state. The file a completed device-code login
    // leaves in its credentials store is the one signal; which file depends on
    // the configured endpoints (kimi-auth.ts). Captured 2026-08-07 and
    // 2026-12-09.
    credentialProbe: kimiCredentialFile,
    // A device code in the terminal, with a link to its page.
    loginArgs: ['login'],
    setup: cliSetup(
      'https://moonshotai.github.io/kimi-code/en/guides/getting-started.html',
      // The npm package asks for Node 24.15 or newer; the script brings its own.
      scriptInstall({
        posix: 'https://code.kimi.ai/kimi-code/install.sh',
        windows: 'https://code.kimi.ai/kimi-code/install.ps1',
      }),
    ),
  },
  {
    id: 'kiro',
    name: 'Kiro',
    maker: 'Amazon',
    command: 'kiro-cli',
    args: ['acp'],
    verified: false,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://kiro.dev/docs/cli/',
      scriptInstall({
        posix: 'https://cli.kiro.dev/install',
        windows: 'https://cli.kiro.dev/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'bob',
    name: 'IBM Bob',
    maker: 'IBM',
    command: 'bob',
    args: ['acp'],
    // Initialize captured from bob 2.2.0 on 2026-12-30; session/new answered
    // auth_required (-32000) while signed out.
    verified: true,
    // No login command: the first interactive run signs in.
    sessionModels: true,
    setup: cliSetup('https://bob.ibm.com/docs/shell', 'npm install -g @ibm/bob', true),
  },
  {
    id: 'muse',
    name: 'Muse Code',
    maker: 'Meta',
    command: 'muse',
    args: ['acp'],
    // As the registry starts it: ACP is still behind this switch.
    env: { MUSE_EXPERIMENTAL_ACP: 'on' },
    verified: false,
    // No login command: the first interactive run asks, and `/login` in it.
    sessionModels: true,
    setup: cliSetup(
      'https://dev.meta.ai/docs/muse-code',
      scriptInstall({
        posix: 'https://dev.meta.ai/install.sh',
        windows: 'https://dev.meta.ai/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'minimax',
    name: 'MiniMax Code',
    maker: 'MiniMax',
    command: 'mcode',
    args: ['acp'],
    // Initialize captured from mcode 0.9.4 on 2026-12-30; session/new answered
    // auth_required (-32000) while signed out and named this command.
    verified: true,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup('https://agent.minimax.io', 'npm install -g @minimax-ai/code', true),
  },
  {
    id: 'gitlab-duo',
    name: 'GitLab Duo',
    maker: 'GitLab',
    command: 'duo',
    args: ['acp'],
    verified: false,
    // No login command: the first interactive run signs in.
    sessionModels: true,
    setup: cliSetup(
      'https://docs.gitlab.com/user/gitlab_duo_cli/',
      scriptInstall({ posix: `${GITLAB_DUO_SCRIPTS}.sh`, windows: `${GITLAB_DUO_SCRIPTS}.ps1` }),
      true,
    ),
  },
  {
    id: 'poolside',
    name: 'Poolside',
    maker: 'Poolside',
    command: 'pool',
    args: ['acp'],
    verified: false,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/poolsideai/pool',
      scriptInstall({
        posix: 'https://downloads.poolside.ai/pool/install.sh',
        windows: 'https://downloads.poolside.ai/pool/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'stakpak',
    name: 'Stakpak',
    maker: 'Stakpak',
    command: 'stakpak',
    args: ['acp'],
    verified: false,
    loginArgs: ['auth', 'login'],
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/stakpak/agent',
      // Windows has a download of its own; that is the guide's job.
      scriptInstall({ posix: 'https://stakpak.dev/install.sh' }),
    ),
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    maker: 'Google',
    command: 'gemini',
    // `--experimental-acp` before 0.33; the CLI still takes that name, and warns.
    args: ['--acp'],
    verified: true,
    // No login command: the first interactive run asks for a key or an account.
    sessionModels: true,
    setup: cliSetup('https://geminicli.com/docs/get-started/', 'npm install -g @google/gemini-cli'),
    // Free accounts and the Google AI plans moved to Antigravity, a provider of its own.
    problem:
      'Google ended sign-in with a personal account in June 2026. It takes a paid API key or a company account.',
  },
  {
    id: 'qwen',
    name: 'Qwen Code',
    maker: 'Alibaba',
    command: 'qwen',
    args: ['--acp'],
    verified: false,
    // No login command: `/auth` in the interactive CLI.
    sessionModels: true,
    setup: cliSetup(
      'https://qwenlm.github.io/qwen-code-docs/en/users/quickstart/',
      'npm install -g @qwen-code/qwen-code@latest',
    ),
  },
  {
    id: 'amp',
    name: 'Amp',
    maker: 'Amp',
    // Amp's own CLI speaks no ACP: amp-acp, a project of its community, runs it.
    command: 'amp-acp',
    args: [],
    verified: false,
    loginCommand: 'amp',
    loginArgs: ['login'],
    sessionModels: true,
    // Two programs, Amp's CLI and then the adapter: that is the guide's job.
    setup: cliSetup('https://github.com/tao12345666333/amp-acp#installation', undefined, true),
  },
  {
    id: 'crush',
    name: 'Crush',
    maker: 'Charm',
    command: 'crush',
    args: ['acp'],
    verified: false,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/charmbracelet/crush#installation',
      'npm install -g @charmland/crush',
      true,
    ),
  },
  {
    id: 'hermes',
    name: 'Hermes',
    maker: 'Nous Research',
    command: 'hermes',
    args: ['acp'],
    verified: false,
    // Hermes has no account; this picks the model provider and its key.
    loginArgs: ['model'],
    sessionModels: true,
    // Its installer leaves the ACP part out, which is a second step in the guide.
    setup: cliSetup('https://hermesagent.com/docs/user-guide/features/acp', undefined),
  },
  {
    id: 'openhands',
    name: 'OpenHands',
    maker: 'OpenHands',
    command: 'openhands',
    args: ['acp'],
    verified: false,
    // Its CLI runs on Windows only inside WSL, where this app cannot start it.
    platforms: ['darwin', 'linux'],
    // No login command: `/settings` in the interactive CLI.
    sessionModels: true,
    setup: cliSetup(
      'https://docs.openhands.dev/openhands/usage/cli/installation',
      scriptInstall({ posix: 'https://install.openhands.dev/install.sh' }),
    ),
  },
  {
    id: 'cortex',
    name: 'Cortex Code',
    maker: 'Snowflake',
    command: 'cortex',
    args: ['acp', 'serve'],
    verified: false,
    loginArgs: ['auth', 'login'],
    sessionModels: true,
    setup: cliSetup(
      'https://docs.snowflake.com/en/user-guide/cortex-code/cortex-code-cli',
      scriptInstall({
        posix: 'https://ai.snowflake.com/static/cc-scripts/install.sh',
        windows: 'https://ai.snowflake.com/static/cc-scripts/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'command-code',
    name: 'Command Code',
    maker: 'Command Code',
    // Its short name is `cmd`, which is the shell on Windows.
    command: 'command-code',
    args: ['acp'],
    verified: false,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://commandcode.ai/docs/quickstart',
      'npm install -g command-code@latest',
      true,
    ),
  },
  {
    id: 'autohand',
    name: 'Autohand Code',
    maker: 'Autohand AI',
    command: 'autohand',
    args: ['--acp'],
    verified: false,
    loginArgs: ['--login'],
    sessionModels: true,
    // Every one of its installers replaces any `agent` command on the PATH, which is Cursor's,
    // and asks macOS for control of the screen: read about that first, so no single press here.
    setup: cliSetup('https://github.com/autohandai/code-cli#installation', undefined, true),
  },
  {
    id: 'kimchi',
    name: 'Kimchi',
    maker: 'CAST AI',
    command: 'kimchi',
    args: ['--mode', 'acp'],
    verified: false,
    loginArgs: ['login'],
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/getkimchi/kimchi#installation',
      scriptInstall({
        posix: 'https://github.com/getkimchi/kimchi/releases/latest/download/install.sh',
        windows: 'https://github.com/getkimchi/kimchi/releases/latest/download/install.ps1',
      }),
      true,
    ),
  },
  {
    id: 'dirac',
    name: 'Dirac',
    maker: 'Dirac Delta Labs',
    command: 'dirac',
    args: ['--acp'],
    verified: false,
    loginArgs: ['auth'],
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/dirac-run/dirac/blob/master/cli/README.md',
      'npm install -g dirac-cli',
    ),
  },
  {
    id: 'nova',
    name: 'Nova',
    maker: 'Compass AI',
    command: 'nova',
    args: ['acp'],
    verified: false,
    loginArgs: ['setup'],
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/Compass-Agentic-Platform/nova',
      'npm install -g @compass-ai/nova',
    ),
  },
  {
    id: 'sigit',
    name: 'siGit Code',
    maker: 'smbCloud',
    command: 'sigit',
    args: ['--acp'],
    verified: false,
    // Models run on this computer, so there is nothing to sign in to.
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/getsigit/sigit/blob/main/docs/install.md',
      'npm install -g @getsigit/sigit',
    ),
  },
  {
    id: 'vtcode',
    name: 'VT Code',
    maker: 'vinhnx',
    command: 'vtcode',
    args: ['acp'],
    // As the registry starts it: ACP is off without these. The last one makes it ask before it
    // acts, where it would trust every folder by itself.
    env: {
      VT_ACP_ENABLED: '1',
      VT_ACP_ZED_ENABLED: '1',
      VT_ACP_ZED_WORKSPACE_TRUST: 'tools_policy',
    },
    verified: false,
    // No login command without a provider's name: the first interactive run asks.
    sessionModels: true,
    setup: cliSetup(
      'https://github.com/vinhnx/VTCode/blob/main/docs/installation/README.md',
      scriptInstall({
        posix: 'https://raw.githubusercontent.com/vinhnx/vtcode/main/scripts/install.sh',
        windows: 'https://raw.githubusercontent.com/vinhnx/vtcode/main/scripts/install.ps1',
      }),
    ),
  },
  {
    id: 'fast-agent',
    name: 'fast-agent',
    maker: 'fast-agent',
    command: 'fast-agent-acp',
    // `-x` lets it run commands, as the registry starts it.
    args: ['-x'],
    verified: false,
    sessionModels: true,
    // Through uv, with a key of your own to put in place: the guide's job.
    setup: cliSetup('https://fast-agent.ai/acp/', undefined),
  },
  {
    id: 'deepagents',
    name: 'Deep Agents',
    maker: 'LangChain',
    command: 'deepagents-acp',
    args: [],
    verified: false,
    sessionModels: true,
    // Its key comes from the environment alone, so a press would leave it unable to answer.
    setup: cliSetup('https://www.npmjs.com/package/deepagents-acp', undefined),
  },
]

/** The agents offered in listings on a system — retirement hides an agent everywhere new. */
export const listedAgents = (platform: NodeJS.Platform = process.platform): AcpAgentSpec[] =>
  ACP_AGENTS.filter(
    (agent) => !agent.retired && (!agent.platforms || agent.platforms.includes(platform)),
  )
export const LISTED_AGENTS: AcpAgentSpec[] = listedAgents()

/** Resolves retired agents too: resume must outlive the listing. */
export function findAgentSpec(id: string): AcpAgentSpec | undefined {
  return ACP_AGENTS.find((agent) => agent.id === id)
}

/** Whether `acpSignOut` can sign this agent out, so the UI offers it only then. */
export function acpCanSignOut(spec: AcpAgentSpec): boolean {
  return Boolean(spec.logoutArgs ?? spec.credentialProbe)
}

/**
 * The listed agents and whether each is here. One that installs through a program this
 * computer has not got says so, since its command could only fail.
 */
export async function detectAgents(
  has: (command: string) => Promise<boolean> = isInstalled,
): Promise<Array<AcpAgentSpec & { installed: boolean }>> {
  const looked = new Map<string, Promise<boolean>>()
  const here = (command: string) => {
    const found = looked.get(command) ?? has(command)
    looked.set(command, found)
    return found
  }
  return Promise.all(
    LISTED_AGENTS.map(async (agent) => {
      const installed = await here(agent.command)
      const needs = installed
        ? undefined
        : await missingForInstall(agent.setup.installCommand, here)
      return {
        ...agent,
        ...(needs ? { setup: { ...agent.setup, installNeeds: needs } } : {}),
        installed,
      }
    }),
  )
}

/** The models of an agent that names none on a session, from what its CLI prints. */
export async function discoverAgentModels(agentId: string): Promise<Model[]> {
  if (agentId !== 'kimi') return []
  let models: Model[]
  try {
    // Kept for Kimi 0.x, whose CLI exposes this catalog. Kimi 1.5 removed the
    // command and its ACP session currently exposes no config options, so that
    // version falls back to the provider default instead of showing controls
    // the wire cannot apply.
    models = parseKimiModels(await captureCli('kimi', ['provider', 'list', '--json']))
  } catch (error) {
    // Only treat the removed `provider` subcommand as an empty catalog; rethrow
    // transient failures so ModelListCache preserves its last good model list.
    const message = error instanceof Error ? error.message : String(error)
    if (
      /\b(?:no such command|unknown command|unrecognized|invalid choice|unexpected argument)\b/i.test(
        message,
      )
    ) {
      return []
    }
    throw error
  }
  // The legacy catalog can name graded efforts, but the ACP version paired
  // with it only drives model selection. Keep the parser accurate while the
  // selectable rows report only controls this adapter can actually apply.
  return models.map((model) => {
    const selectable = { ...model, reasoningEfforts: [] }
    delete selectable.defaultReasoningEffort
    return selectable
  })
}

/** The K version in a Kimi model name: `K2.8 Preview`, `K2.7 Code Highspeed`, `K3-256k`. */
const KIMI_GENERATION = /(?:^|[\s\-_/])k(\d+(?:\.\d+)*)(?=$|[\s\-_/])/i

export function parseKimiModels(output: string): Model[] {
  const parsed = KimiModelsSchema.parse(JSON.parse(output))
  return Object.entries(parsed.models).map(([id, details], index) => {
    const displayName = details.displayName ?? id
    // Kimi names its variants with words after the version (Preview, Code
    // Highspeed), which read as separate families, so K3 replaced nothing.
    // Every K version is one line of models: a newer K supersedes the older
    // ones, and the variants of the newest stay side by side.
    const generation = KIMI_GENERATION.exec(displayName)?.[1]
    return {
      id,
      displayName,
      isDefault: index === 0,
      reasoningEfforts: details.supportEfforts ?? [],
      ...(details.defaultEffort
        ? {
            defaultReasoningEffort: details.defaultEffort,
          }
        : {}),
      serviceTiers: [],
      lab: 'Moonshot',
      ...(generation ? { family: 'kimi-k', generation } : {}),
    }
  })
}

/**
 * Run a short CLI command and collect what it prints. `anyExit` keeps the
 * output of a command that reports a state through its exit code too, such
 * as a status check that exits 1 while signed out.
 */
export function captureCli(
  command: string,
  args: string[],
  timeoutMs = 5000,
  options: { anyExit?: boolean } = {},
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawnCli(command, args)
    let output = ''
    let settled = false
    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      void killTree(child).then(() => {
        if (error) reject(error)
        else resolve(output)
      }, reject)
    }
    const timer = setTimeout(() => {
      finish(new Error(`${command} ${args[0]} timed out`))
    }, timeoutMs)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => (output += chunk))
    child.on('error', (error) => finish(error))
    child.on('close', (code) =>
      finish(code === 0 || options.anyExit ? undefined : new Error(`${command} ${args[0]} failed`)),
    )
  })
}
