import { ChildProcess } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it } from 'vitest'
import { piAccount, probePiAvailableModels } from './account.js'

const made: string[] = []
const home = () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'pi-account-'))
  made.push(folder)
  return folder
}
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true })
})

class FakePiChild extends ChildProcess {
  override stdin = new PassThrough()
  override stdout = new PassThrough()
  override stderr = new PassThrough()
  override stdio: [PassThrough, PassThrough, PassThrough, null, null] = [
    this.stdin,
    this.stdout,
    this.stderr,
    null,
    null,
  ]

  kill(): boolean {
    queueMicrotask(() => this.emit('exit', null))
    return true
  }
}

// Settings read Pi as "Signed out" always: the server had no way to ask.
describe('piAccount', () => {
  it('is signed out with no key and nothing in its folder', async () => {
    expect(await piAccount({}, home())).toEqual({ signedIn: false })
  })

  it('is signed in once Pi keeps a sign-in or a provider of its own in its folder', async () => {
    const own = home()
    mkdirSync(path.join(own, '.pi', 'agent'), { recursive: true })
    writeFileSync(path.join(own, '.pi', 'agent', 'auth.json'), '{}')
    expect(await piAccount({}, own)).toEqual({ signedIn: true })

    const moved = home()
    writeFileSync(path.join(moved, 'models.json'), '{}')
    expect(await piAccount({ PI_CODING_AGENT_DIR: moved }, home())).toEqual({ signedIn: true })
  })

  it('is signed in with a key in the environment (including Pi extended provider vars, S118)', async () => {
    expect(await piAccount({ OPENROUTER_API_KEY: 'sk-test' }, home())).toEqual({ signedIn: true })
    expect(await piAccount({ DEEPSEEK_API_KEY: 'sk-deepseek' }, home())).toEqual({ signedIn: true })
    expect(await piAccount({ KIMI_API_KEY: 'sk-kimi' }, home())).toEqual({ signedIn: true })
    expect(await piAccount({ NVIDIA_API_KEY: 'nvapi-test' }, home())).toEqual({ signedIn: true })
    expect(await piAccount({ HF_TOKEN: 'hf_test' }, home())).toEqual({ signedIn: true })
    expect(await piAccount({ COPILOT_GITHUB_TOKEN: 'ghu_test' }, home())).toEqual({
      signedIn: true,
    })
    expect(await piAccount({ OPENAI_API_KEY: '  ' }, home())).toEqual({ signedIn: false })
  })

  it('uses get_available_models probe when provided and rejects on failed probe (S118)', async () => {
    const own = home()
    mkdirSync(path.join(own, '.pi', 'agent'), { recursive: true })
    // Even with an empty auth.json created by Pi, 0 available models reports signed out.
    writeFileSync(path.join(own, '.pi', 'agent', 'auth.json'), '{}')
    expect(await piAccount({}, own, { probeModels: async () => 0 })).toEqual({ signedIn: false })
    expect(await piAccount({}, own, { probeModels: async () => 2 })).toEqual({ signedIn: true })
    await expect(
      piAccount({}, own, {
        probeModels: async () => {
          throw new Error('pi unavailable')
        },
      }),
    ).rejects.toThrow('pi unavailable')
  })

  it('probePiAvailableModels counts models from get_available_models in ephemeral RPC mode', async () => {
    const child = new FakePiChild()
    child.stdin.setEncoding('utf8')
    child.stdin.on('data', (chunk: string) => {
      for (const line of chunk.split('\n').filter(Boolean)) {
        const req = JSON.parse(line) as { id: string; type: string }
        child.stdout.write(
          `${JSON.stringify({
            id: req.id,
            type: 'response',
            command: req.type,
            success: true,
            data:
              req.type === 'get_available_models'
                ? {
                    models: [
                      { provider: 'deepseek', id: 'deepseek-chat' },
                      { provider: 'ollama', id: 'llama3' },
                    ],
                  }
                : {},
          })}\n`,
        )
      }
    })
    const count = await probePiAvailableModels({ spawn: () => child })
    expect(count).toBe(2)
  })
})
