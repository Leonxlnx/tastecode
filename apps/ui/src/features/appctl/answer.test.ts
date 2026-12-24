// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { answerAppCommands, appCommandsAnswered, runAppCommand } from '../../engine/lib/app-control'
import { clientCapabilities } from '../../engine/lib/browser-capability'
import { toolRow } from '../../engine/chat/items'
import { notifyLevel, whileWorking } from '../../chat/store'
import { setThemeChoice, themeChoice } from '../../theme'
import { answer, startAppAnswers, undoAppSetting } from './answer'

const id = '00000000-0000-4000-8000-00000000000a'
let stop: (() => void) | undefined

beforeEach(() => {
  localStorage.clear()
  setThemeChoice('system')
})
afterEach(() => {
  stop?.()
  stop = undefined
})

describe('the window answers app commands', () => {
  it('reads the four settings with their allowed values and nothing of a chat', async () => {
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
