import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { PiAdapter, type PiAdapterOptions } from './adapter.js'

/**
 * Whether Pi has a way to reach a model, read without starting it: Pi has no account of its
 * own and no status command. It signs in per model provider, through `/login` or a key, and
 * keeps those in `auth.json` in its agent folder (`PI_CODING_AGENT_DIR`, else `~/.pi/agent`);
 * a provider of your own lives in `models.json` there; a key can also come from the
 * environment. Existence only: those files hold credentials and are never read.
 */
export const PI_KEY_VARIABLES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'CEREBRAS_API_KEY',
  'XAI_API_KEY',
  'OPENROUTER_API_KEY',
  'ZAI_API_KEY',
  'MISTRAL_API_KEY',
  'DEEPSEEK_API_KEY',
  'KIMI_API_KEY',
  'MOONSHOT_API_KEY',
  'MINIMAX_API_KEY',
  'MINIMAX_CN_API_KEY',
  'HF_TOKEN',
  'HUGGINGFACE_API_KEY',
  'NVIDIA_API_KEY',
  'COPILOT_GITHUB_TOKEN',
  'GITHUB_COPILOT_TOKEN',
  'GH_TOKEN',
  'GITHUB_TOKEN',
  'AZURE_OPENAI_API_KEY',
  'GOOGLE_CLOUD_PROJECT',
  'GCLOUD_PROJECT',
  'GOOGLE_APPLICATION_CREDENTIALS',
  'AWS_ACCESS_KEY_ID',
  'AWS_PROFILE',
  'AWS_BEARER_TOKEN_BEDROCK',
  'AI_GATEWAY_API_KEY',
  'VERCEL_AI_GATEWAY_API_KEY',
  'TOGETHER_API_KEY',
  'FIREWORKS_API_KEY',
  'PERPLEXITY_API_KEY',
  'COHERE_API_KEY',
  'VENICE_API_KEY',
  'KILOCODE_API_KEY',
  'OPENCODE_API_KEY',
  'CLOUDFLARE_API_TOKEN',
  'CHUTES_API_KEY',
  'BASETEN_API_KEY',
  'SYNTHETIC_API_KEY',
  'OLLAMA_API_KEY',
] as const

const FILES = ['auth.json', 'models.json'] as const

export type PiAccountOptions = {
  /**
   * Optional model-readiness probe (e.g. `probePiAvailableModels`) that asks Pi's
   * `get_available_models` directly without reading credentials. Rejections propagate so
   * callers preserve an unknown state instead of falsely reporting signed out.
   */
  probeModels?: () => Promise<number>
}

export async function piAccount(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  options: PiAccountOptions = {},
): Promise<{ signedIn: boolean }> {
  if (options.probeModels) {
    return { signedIn: (await options.probeModels()) > 0 }
  }
  if (PI_KEY_VARIABLES.some((name) => (env[name] ?? '').trim() !== '')) return { signedIn: true }
  const folder = env['PI_CODING_AGENT_DIR'] || path.join(home, '.pi', 'agent')
  for (const file of FILES) {
    try {
      await access(path.join(folder, file))
      return { signedIn: true }
    } catch {
      // Not there: the next one may be.
    }
  }
  return { signedIn: false }
}

/**
 * Counts models Pi can run right now via an ephemeral `--no-session --mode rpc`
 * `get_available_models` call. Never reads credential files.
 */
export async function probePiAvailableModels(
  options: Pick<PiAdapterOptions, 'args' | 'spawn' | 'workspacePath'> & {
    command?: string
  } = {},
): Promise<number> {
  const adapter = new PiAdapter({
    command: options.command ?? 'pi',
    ...(options.args ? { args: options.args } : {}),
    ...(options.spawn ? { spawn: options.spawn } : {}),
    ...(options.workspacePath ? { workspacePath: options.workspacePath } : {}),
  })
  try {
    return await adapter.availableModelCount()
  } finally {
    await adapter.dispose()
  }
}
