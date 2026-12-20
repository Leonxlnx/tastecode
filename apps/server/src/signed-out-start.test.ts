import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { commandEnvironment, setCommandEnvironment } from '@harness/proc/cli'
import { afterEach, describe, expect, it } from 'vitest'
import { dataFolder } from './data-location.js'
import { enterSignedOutStart, SIGNED_OUT_FOLDER, signedOutStart } from './signed-out-start.js'

const made: string[] = []
const folder = () => {
  const one = mkdtempSync(path.join(os.tmpdir(), 'signed-out-'))
  made.push(one)
  return one
}

afterEach(() => {
  setCommandEnvironment('cursor-agent')
  setCommandEnvironment('agy')
  for (const one of made.splice(0)) rmSync(one, { recursive: true, force: true })
})

describe('starting with separate sign-ins', () => {
  it('changes nothing while the folder is not there', () => {
    const data = folder()
    const env: NodeJS.ProcessEnv = { CODEX_HOME: 'mine' }
    expect(signedOutStart(data)).toBeUndefined()
    expect(enterSignedOutStart(data, env, () => undefined)).toBeUndefined()
    expect(env).toEqual({ CODEX_HOME: 'mine' })
    expect(commandEnvironment('cursor-agent')).toBeUndefined()
  })

  it('gives every agent a home of its own inside the folder', () => {
    const data = folder()
    const root = path.join(data, SIGNED_OUT_FOLDER)
    mkdirSync(root)
    const env: NodeJS.ProcessEnv = { CLAUDE_CONFIG_DIR: 'mine', PATH: 'bin' }
    const lines: string[] = []
    const start = enterSignedOutStart(data, env, (line) => lines.push(line))
    expect(start?.root).toBe(root)
    expect(env).toMatchObject({
      PATH: 'bin',
      HARNESS_DATA_DIR: data,
      CLAUDE_CONFIG_DIR: path.join(root, 'claude-code'),
      CODEX_HOME: path.join(root, 'codex'),
      GROK_HOME: path.join(root, 'grok'),
      XDG_DATA_HOME: path.join(root, 'opencode'),
      CURSOR_CONFIG_DIR: path.join(root, 'cursor', 'config'),
    })
    // Codex refuses a CODEX_HOME that does not exist.
    for (const home of ['claude-code', 'codex', 'grok', 'opencode'])
      expect(existsSync(path.join(root, home))).toBe(true)
    // Cursor and agy keep their sign-in where only a general variable reaches: for them only.
    const cursor = commandEnvironment('cursor-agent')
    const agy = commandEnvironment('C:\\Users\\x\\AppData\\Local\\agy\\bin\\agy.exe')
    expect(Object.values(cursor ?? {})[0]).toContain(path.join(root, 'cursor'))
    expect(Object.values(agy ?? {})[0]).toBe(path.join(root, 'antigravity'))
    expect(commandEnvironment('claude')).toBeUndefined()
    expect(lines.join('\n')).toContain(root)
  })

  it('keeps a data folder already named', () => {
    const data = folder()
    mkdirSync(path.join(data, SIGNED_OUT_FOLDER))
    const env: NodeJS.ProcessEnv = { HARNESS_DATA_DIR: data }
    enterSignedOutStart(data, env, () => undefined)
    expect(env['HARNESS_DATA_DIR']).toBe(data)
    expect(dataFolder(env)).toBe(data)
  })

  it('takes Cursor and agy variables by platform', () => {
    const data = folder()
    mkdirSync(path.join(data, SIGNED_OUT_FOLDER))
    expect(Object.keys(signedOutStart(data, 'win32')!.commands['cursor-agent']!)).toEqual([
      'APPDATA',
    ])
    expect(Object.keys(signedOutStart(data, 'win32')!.commands['agy']!)).toEqual(['USERPROFILE'])
    expect(Object.keys(signedOutStart(data, 'linux')!.commands['cursor-agent']!)).toEqual([
      'XDG_CONFIG_HOME',
    ])
    expect(Object.keys(signedOutStart(data, 'darwin')!.commands['agy']!)).toEqual(['HOME'])
  })
})
