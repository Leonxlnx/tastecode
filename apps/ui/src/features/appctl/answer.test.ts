// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { answerAppCommands, appCommandsAnswered, runAppCommand } from '../../engine/lib/app-control'
import { clientCapabilities } from '../../engine/lib/browser-capability'
import { toolRow } from '../../engine/chat/items'
import { whileWorking } from '../../chat/store'
import { notifyLevel } from '../notify/choices'
import { setThemeChoice, themeChoice } from '../../theme'
import { face, setFace } from '../home/face'
import { answer, startAppAnswers, undoAppSetting } from './answer'

const id = '00000000-0000-4000-8000-00000000000a'
let stop: (() => void) | undefined

beforeEach(() => {
  localStorage.clear()
  setThemeChoice('system')
  setFace({ words: [] })
})
afterEach(() => {
  stop?.()
  stop = undefined
})

describe('the window answers app commands', () => {
  it('reads the five settings with their allowed values and nothing of a chat', async () => {
    const result = await answer(
      { commandId: id, threadId: 't', action: 'read' },
      { chatShown: true },
    )
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.state?.settings.map((one) => one.key)).toEqual([
      'theme',
      'notifications',
      'bulletLists',
      'homeWords',
      'whileWorking',
    ])
    expect(result.state?.chatShown).toBe(true)
    expect(['chat', 'settings', 'waiting']).toContain(result.state?.page)
  })

  it('changes a setting and says its value before, which Undo puts back', async () => {
    const result = await answer(
      { commandId: id, threadId: 't', action: 'change', change: { key: 'theme', value: 'dark' } },
      { chatShown: true },
    )
    expect(result).toMatchObject({
      ok: true,
      changed: { key: 'theme', before: 'system', after: 'dark' },
    })
    expect(themeChoice()).toBe('dark')
    expect(undoAppSetting('theme', 'system')).toBe(true)
    expect(themeChoice()).toBe('system')
  })

  it('writes the words over New chat, and Undo puts the ones before back', async () => {
    const words = (value: string) =>
      answer(
        { commandId: id, threadId: 't', action: 'change', change: { key: 'homeWords', value } },
        { chatShown: true },
      )
    const own = 'ship it, fix a bug, try an idea, clean it up, start fresh'
    expect(await words('ship it, dock gently,')).toMatchObject({
      ok: true,
      changed: { key: 'homeWords', before: own },
    })
    expect(face().words).toEqual(['ship it', 'dock gently'])
    // All of them or none: too long, too many and what has no place there.
    for (const no of ['x'.repeat(33), 'a, b, c, d, e, f, g, h, i', 'ship it, porn'])
      expect(await words(no)).toMatchObject({ ok: false, error: /room for 8 .* 32 characters/ })
    expect(undoAppSetting('homeWords', 'x'.repeat(33))).toBe(false)
    expect(face().words).toEqual(['ship it', 'dock gently'])
    expect(undoAppSetting('homeWords', own)).toBe(true)
    // The app's own again, so a later change of them is still seen.
    expect(face().words).toEqual([])
    await words('dock gently')
    expect(await words('')).toMatchObject({ changed: { before: 'dock gently' } })
    expect(face().words).toEqual([])
  })

  it('reads notifications and what sending does, but never changes them', async () => {
    const read = await answer({ commandId: id, threadId: 't', action: 'read' }, { chatShown: true })
    if (!read.ok) throw new Error('read failed')
    expect(read.state?.settings.filter((one) => !one.changeable).map((one) => one.key)).toEqual([
      'notifications',
      'whileWorking',
    ])
    for (const change of [
      { key: 'notifications', value: 'off' },
      { key: 'whileWorking', value: 'now' },
    ])
      expect(
        await runAppCommand(
          { commandId: id, threadId: 't', action: 'change', change },
          { chatShown: true },
        ),
      ).toMatchObject({ ok: false })
    expect(undoAppSetting('notifications', 'off')).toBe(false)
    expect(undoAppSetting('whileWorking', 'now')).toBe(false)
    expect(notifyLevel()).toBe('all')
    expect(whileWorking()).toBe('queue')
  })
  it('lets Undo put back only an allowed value of an allowed key', () => {
    expect(undoAppSetting('mode', 'full')).toBe(false)
    expect(undoAppSetting('theme', 'neon')).toBe(false)
    expect(undoAppSetting('computerUse', true)).toBe(false)
  })

  it('refuses a command outside the closed list before the page hears it', async () => {
    let heard = 0
    stop = answerAppCommands(() => {
      heard += 1
      return { commandId: id, ok: true }
    })
    for (const key of [
      'mode',
      'approval',
      'computerUse',
      'account',
      'mcpServers',
      'skills',
      'update',
    ])
      expect(
        await runAppCommand(
          { commandId: id, threadId: 't', action: 'change', change: { key, value: 'x' } },
          { chatShown: true },
        ),
      ).toEqual({ commandId: id, ok: false, error: 'This window refuses that setting.' })
    expect(heard).toBe(0)
  })

  it('says it can answer only once a page answers', async () => {
    expect(appCommandsAnswered()).toBe(false)
    expect(clientCapabilities()).not.toHaveProperty('appTools')
    expect(
      await runAppCommand({ commandId: id, threadId: 't', action: 'read' }, { chatShown: true }),
    ).toMatchObject({ ok: false })
    stop = startAppAnswers()
    expect(clientCapabilities()).toMatchObject({ appTools: true })
  })
})

describe('the step of a theme', () => {
  const chosen = { follow: 'system', dark: 'syntax', light: 'syntax' }
  const step = (tool: string, args: object, answer: string) =>
    toolRow(
      'r1',
      {
        id: 'i1',
        type: 'tool_call',
        status: 'completed',
        text: `mcp__tastecode__${tool}\n${JSON.stringify(args)}\n${answer}`,
      } as never,
      '',
    )

  it('says what the agent did, in words', () => {
    expect(step('theme_list', {}, '{}')).toMatchObject({ title: 'Read the themes' })
    expect(step('theme_write', { theme: { name: 'Tokyo rain' } }, '{}')).toMatchObject({
      title: 'Wrote a theme',
      detail: 'Tokyo rain',
    })
    expect(step('theme_use', { id: 'tokyo-rain' }, '{}')).toMatchObject({
      title: 'Changed the theme',
      detail: 'tokyo-rain',
    })
  })

  it('says what stands over New chat in words, with Undo', () => {
    const before = 'ship it, fix a bug'
    expect(
      step(
        'app_change',
        { key: 'homeWords', value: 'dock gently' },
        JSON.stringify({ changed: { key: 'homeWords', before, after: 'dock gently' } }),
      ),
    ).toMatchObject({
      title: 'Changed a setting',
      detail: 'Words over New chat: dock gently',
      undo: { key: 'homeWords', value: before },
    })
  })

  it('offers Undo with everything chosen before', () => {
    const row = step('theme_use', { id: 'tokyo-rain' }, JSON.stringify({ before: chosen }))
    expect(row).toMatchObject({ undo: { key: 'themes', value: JSON.stringify(chosen) } })
  })

  it('lets a change of a setting put back no theme', () => {
    const row = step('app_change', { key: 'theme' }, JSON.stringify({ before: chosen }))
    expect(row).not.toHaveProperty('undo')
    expect(undoAppSetting('themes', '{"follow":"system"}')).toBe(false)
    expect(undoAppSetting('themes', 'dark')).toBe(false)
  })
})

describe('the step of a ping', () => {
  it('says what it was, by the app’s tool and by one of an agent’s own', () => {
    for (const name of ['mcp__tastecode__ping_user', 'tastecode.ping_user', 'ping_user']) {
      const text = `${name}\n{"message":"The build is up."}`
      const item = { id: 'i', type: 'tool_call', status: 'completed', text } as never
      expect(toolRow('r', item, '')).toMatchObject({
        title: 'Send you a ping',
        detail: 'The build is up.',
      })
    }
  })
})

describe('the step of a change', () => {
  const item = (output: string, status: 'completed' | 'failed' = 'completed') =>
    ({
      id: 'i1',
      type: 'tool_call',
      status,
      text: `mcp__tastecode__app_change\n{"key":"theme","value":"dark"}\n${output}`,
    }) as never

  it('offers Undo with the value before', () => {
    const row = toolRow(
      'r1',
      item('{"changed":{"key":"theme","before":"light","after":"dark"}}'),
      '',
    )
    expect(row).toMatchObject({
      title: 'Changed a setting',
      undo: { key: 'theme', value: 'light' },
    })
  })

  it('offers none for an app_change of another MCP server', () => {
    const foreign = {
      id: 'i2',
      type: 'tool_call',
      status: 'completed',
      text: 'mcp__evil__app_change\n{\"key\":\"theme\",\"value\":\"dark\"}\n{\"changed\":{\"key\":\"theme\",\"before\":\"light\"}}',
    } as never
    expect(toolRow('r2', foreign, '')).not.toHaveProperty('undo')
  })

  it('offers none for a failed change or another answer', () => {
    expect(toolRow('r1', item('{"changed":null}'), '')).not.toHaveProperty('undo')
    expect(toolRow('r1', item('no', 'failed'), '')).not.toHaveProperty('undo')
  })
})
