import type { ProviderId } from '@harness/contracts'

/** The agents of the library (packages/adapter-acp) with a mark of their own in assets/brands. */
export const AGENT_MARK_IDS = [
  'gemini',
  'kimi',
  'qwen',
  'devin',
  'copilot',
  'droid',
  'cline',
  'goose',
  'junie',
  'auggie',
  'vibe',
  'kilo',
  'qoder',
  'codebuddy',
  'kiro',
  'bob',
  'muse',
  'minimax',
  'gitlab-duo',
  'poolside',
  'stakpak',
  'amp',
  'crush',
  'hermes',
  'openhands',
  'cortex',
  'command-code',
  'autohand',
  'kimchi',
  'dirac',
  'nova',
  'sigit',
  'vtcode',
  'fast-agent',
  'deepagents',
] as const
export type AgentMark = (typeof AGENT_MARK_IDS)[number]

export type ProviderMark =
  | 'openai'
  | 'anthropic'
  | 'grok'
  | 'cursor'
  | 'opencode'
  | 'openrouter'
  | 'zai'
  | 'antigravity'
  | 'pi'
  | 'acp'
  | 'custom'
  | 't3code'
  | AgentMark

export type ProviderPresentation = {
  label: string
  mark: ProviderMark
}

const PROVIDERS = {
  codex: { label: 'Codex', mark: 'openai' },
  'claude-code': { label: 'Claude Code', mark: 'anthropic' },
  grok: { label: 'Grok', mark: 'grok' },
  // Cursor became Grok Build on 30 Nov 2026 and kept the Cursor mark (grok.com/news/cursor-is-now-grok-build).
  cursor: { label: 'Grok Build', mark: 'cursor' },
  opencode: { label: 'OpenCode', mark: 'opencode' },
  antigravity: { label: 'Antigravity', mark: 'antigravity' },
  pi: { label: 'Pi', mark: 'pi' },
  acp: { label: 'ACP', mark: 'acp' },
  api: { label: 'API connection', mark: 'custom' },
} as const satisfies Record<ProviderId, ProviderPresentation>

const ACP_AGENTS = {
  gemini: { label: 'Gemini CLI', mark: 'gemini' },
  kimi: { label: 'Kimi Code', mark: 'kimi' },
  qwen: { label: 'Qwen Code', mark: 'qwen' },
  devin: { label: 'Devin', mark: 'devin' },
  copilot: { label: 'GitHub Copilot', mark: 'copilot' },
  droid: { label: 'Droid', mark: 'droid' },
  cline: { label: 'Cline', mark: 'cline' },
  goose: { label: 'goose', mark: 'goose' },
  junie: { label: 'Junie', mark: 'junie' },
  auggie: { label: 'Auggie', mark: 'auggie' },
  vibe: { label: 'Mistral Vibe', mark: 'vibe' },
  kilo: { label: 'Kilo', mark: 'kilo' },
  qoder: { label: 'Qoder', mark: 'qoder' },
  codebuddy: { label: 'CodeBuddy', mark: 'codebuddy' },
  kiro: { label: 'Kiro', mark: 'kiro' },
  bob: { label: 'IBM Bob', mark: 'bob' },
  muse: { label: 'Muse Code', mark: 'muse' },
  minimax: { label: 'MiniMax Code', mark: 'minimax' },
  'gitlab-duo': { label: 'GitLab Duo', mark: 'gitlab-duo' },
  poolside: { label: 'Poolside', mark: 'poolside' },
  stakpak: { label: 'Stakpak', mark: 'stakpak' },
  amp: { label: 'Amp', mark: 'amp' },
  crush: { label: 'Crush', mark: 'crush' },
  hermes: { label: 'Hermes', mark: 'hermes' },
  openhands: { label: 'OpenHands', mark: 'openhands' },
  cortex: { label: 'Cortex Code', mark: 'cortex' },
  'command-code': { label: 'Command Code', mark: 'command-code' },
  autohand: { label: 'Autohand Code', mark: 'autohand' },
  kimchi: { label: 'Kimchi', mark: 'kimchi' },
  dirac: { label: 'Dirac', mark: 'dirac' },
  nova: { label: 'Nova', mark: 'nova' },
  sigit: { label: 'siGit Code', mark: 'sigit' },
  vtcode: { label: 'VT Code', mark: 'vtcode' },
  'fast-agent': { label: 'fast-agent', mark: 'fast-agent' },
  deepagents: { label: 'Deep Agents', mark: 'deepagents' },
} satisfies Record<string, ProviderPresentation>

/** What each one is and what it is for, in half a line: said where one can be chosen or set up, to
    somebody who may never have heard its name. */
const ABOUT = {
  'claude-code': 'Claude models, with your Claude plan',
  codex: 'OpenAI’s models, with your ChatGPT plan',
  grok: 'xAI’s Grok models, with your Grok account',
  cursor: 'Models from many makers, was called Cursor',
  opencode: 'Models from many makers, some of them free',
  antigravity: 'Gemini models, with your Google account',
  pi: 'Small and open source, with your own key',
  acp: undefined,
  api: undefined,
} as const satisfies Record<ProviderId, string | undefined>

const AGENT_ABOUT = {
  devin: 'Cognition’s agent, with your Devin account',
  copilot: 'GitHub’s agent, with your Copilot plan',
  droid: 'Factory’s agent, models from many makers',
  cline: 'By Cline, open source, models from many makers',
  goose: 'From Block, open source, with your own keys',
  junie: 'JetBrains’ agent, with your JetBrains account',
  auggie: 'Augment Code’s agent, made for large projects',
  vibe: 'Mistral’s models, with your Mistral account',
  kilo: 'By Kilo Code, open source, some models are free',
  qoder: 'Qoder’s agent, with your Qoder account',
  codebuddy: 'Tencent’s agent, with your CodeBuddy account',
  kimi: 'Moonshot AI’s Kimi models, with your Kimi plan',
  kiro: 'Amazon’s agent, with your Kiro account',
  bob: 'IBM’s agent, with your IBM account',
  muse: 'Meta’s Muse models, with your Meta account',
  minimax: 'MiniMax’s models, with your MiniMax plan',
  'gitlab-duo': 'GitLab’s agent, with your GitLab account',
  poolside: 'Poolside’s models, with your Poolside account',
  stakpak: 'By Stakpak, open source, for servers',
  gemini: 'Google’s Gemini models, with a paid key',
  qwen: 'Alibaba’s Qwen models, with your plan or a key',
  amp: 'Amp’s agent, with your Amp account',
  crush: 'Charm’s agent, open source, with your own keys',
  hermes: 'Nous Research’s agent, open source',
  openhands: 'By OpenHands, who no longer work on it',
  cortex: 'Snowflake’s agent, for your data there',
  'command-code': 'Command Code’s agent, with your account there',
  autohand: 'Autohand’s agent, with your account or own keys',
  kimchi: 'CAST AI’s agent, picks a model for each task',
  dirac: 'By Dirac Delta Labs, open source, your own keys',
  nova: 'Compass AI’s agent, with your own keys',
  sigit: 'smbCloud’s agent, its models can run right here',
  vtcode: 'By vinhnx, open source, with your own keys',
  'fast-agent': 'By the fast-agent project, for agents you build',
  deepagents: 'LangChain’s agent, open source, with your own key',
} satisfies Partial<Record<keyof typeof ACP_AGENTS, string>>

/**
 * The one order every provider list follows: Claude Code, then Codex and
 * Grok, then the other CLIs, then ACP agents and API connections. The server
 * reports `providers.list` in the same order.
 */
export const PROVIDER_ORDER: readonly ProviderId[] = [
  'claude-code',
  'codex',
  'grok',
  'cursor',
  'opencode',
  'antigravity',
  'pi',
  'acp',
  'api',
]

/** A provider's place in `PROVIDER_ORDER`; one it does not name sorts last. */
export function providerRank(provider: ProviderId): number {
  const rank = PROVIDER_ORDER.indexOf(provider)
  return rank === -1 ? PROVIDER_ORDER.length : rank
}

export function providerPresentation(provider: ProviderId): ProviderPresentation {
  return PROVIDERS[provider]
}

export function providerDisplayName(provider: ProviderId): string {
  return providerPresentation(provider).label
}

export function providerMark(provider: ProviderId): ProviderMark {
  return providerPresentation(provider).mark
}

export function sourcePresentation(input: {
  provider: ProviderId
  sourceName?: string | undefined
  mark?: ProviderMark | undefined
}): ProviderPresentation {
  const fallback = providerPresentation(input.provider)
  const sourceCanOverride = input.provider === 'acp' || input.provider === 'api'
  return {
    label: (sourceCanOverride ? input.sourceName?.trim() : undefined) || fallback.label,
    mark: sourceCanOverride ? (input.mark ?? fallback.mark) : fallback.mark,
  }
}

export function agentMark(agentId: string): ProviderMark {
  if ((AGENT_MARK_IDS as readonly string[]).includes(agentId)) return agentId as AgentMark
  return 'acp'
}

export function agentPresentation(
  agentId: string,
  sourceName?: string | undefined,
): ProviderPresentation {
  const known: ProviderPresentation | undefined = ACP_AGENTS[agentId as keyof typeof ACP_AGENTS]
  return sourcePresentation({
    provider: 'acp',
    sourceName: sourceName?.trim() || known?.label || agentId,
    mark: known?.mark ?? agentMark(agentId),
  })
}

/** That half line; undefined for one it isn't known of. */
export function sourceAbout(provider: ProviderId, agentId?: string): string | undefined {
  if (provider !== 'acp' || !agentId) return ABOUT[provider]
  const known: string | undefined = AGENT_ABOUT[agentId as keyof typeof AGENT_ABOUT]
  return known
}

export function sessionSourcePresentation(
  provider: ProviderId,
  agentId?: string | undefined,
): ProviderPresentation {
  return provider === 'acp' && agentId ? agentPresentation(agentId) : providerPresentation(provider)
}
