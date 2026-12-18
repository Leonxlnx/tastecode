import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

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
] as const

const FILES = ['auth.json', 'models.json'] as const

export async function piAccount(
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<{ signedIn: boolean }> {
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
