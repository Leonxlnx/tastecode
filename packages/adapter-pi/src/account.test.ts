import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { piAccount } from './account.js'

const made: string[] = []
const home = () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'pi-account-'))
  made.push(folder)
  return folder
}
afterEach(() => {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true })
})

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

  it('is signed in with a key in the environment', async () => {
    expect(await piAccount({ OPENROUTER_API_KEY: 'sk-test' }, home())).toEqual({ signedIn: true })
    expect(await piAccount({ OPENAI_API_KEY: '  ' }, home())).toEqual({ signedIn: false })
  })
})
