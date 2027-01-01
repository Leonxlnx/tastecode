import { describe, expect, it } from 'vitest'
import {
  APP_SETTING_KEYS,
  AppCommandSchema,
  AppResultSchema,
  AppSettingChangeSchema,
  PING_MAX,
} from './index.js'
import { channels, methods } from './protocol.js'

const id = '00000000-0000-4000-8000-000000000001'

describe('app settings an agent may change', () => {
  it('lists exactly the look and comfort settings', () => {
    expect(APP_SETTING_KEYS).toEqual(['theme', 'bulletLists', 'homeWords'])
  })

  it('takes each one with its own values only', () => {
    expect(AppSettingChangeSchema.parse({ key: 'theme', value: 'dark' })).toEqual({
      key: 'theme',
      value: 'dark',
    })
    expect(AppSettingChangeSchema.safeParse({ key: 'theme', value: 'neon' }).success).toBe(false)
    expect(AppSettingChangeSchema.safeParse({ key: 'bulletLists', value: 'yes' }).success).toBe(
      false,
    )
    expect(
      AppSettingChangeSchema.parse({ key: 'homeWords', value: 'ship it, dock gently' }),
    ).toEqual({ key: 'homeWords', value: 'ship it, dock gently' })
    for (const value of [['ship it'], 'x'.repeat(301)])
      expect(AppSettingChangeSchema.safeParse({ key: 'homeWords', value }).success).toBe(false)
    // Read only since the review: they could silence notices or stop a turn by themselves.
    expect(AppSettingChangeSchema.safeParse({ key: 'notifications', value: 'off' }).success).toBe(
      false,
    )
    expect(AppSettingChangeSchema.safeParse({ key: 'whileWorking', value: 'now' }).success).toBe(
      false,
    )
  })

  // The hard line: none of these can even be sent.
  it.each([
    ['the mode', { key: 'mode', value: 'full' }],
    ['approvals', { key: 'approval', value: 'full' }],
    ['permissions', { key: 'permissions', value: 'allow-all' }],
    ['computer use', { key: 'computerUse', value: true }],
    ['an account', { key: 'account', value: 'acc-2' }],
    ['signing in', { key: 'signIn', value: true }],
    ['signing out', { key: 'signOut', value: true }],
    ['connections', { key: 'connections', value: [] }],
    ['MCP servers', { key: 'mcpServers', value: [] }],
    ['skills', { key: 'skills', value: 'off' }],
    ['a paid tier', { key: 'serviceTier', value: 'priority' }],
    ['the model', { key: 'model', value: 'any' }],
    ['updates', { key: 'update', value: 'install' }],
    ['another chat', { key: 'thread', value: 'other-chat' }],
    ['a sub-agent setting', { key: 'subagents', value: true }],
  ])('refuses %s', (_what, change) => {
    expect(AppSettingChangeSchema.safeParse(change).success).toBe(false)
    expect(
      AppCommandSchema.safeParse({ commandId: id, threadId: 't', action: 'change', change })
        .success,
    ).toBe(false)
  })

  it('carries commands and answers on the protocol', () => {
    expect(channels['app.command'].parse({ commandId: id, threadId: 't', action: 'read' })).toEqual(
      { commandId: id, threadId: 't', action: 'read' },
    )
    expect(
      methods['app.result'].params.parse({
        commandId: id,
        ok: true,
        changed: { key: 'theme', before: 'dark', after: 'light' },
      }),
    ).toMatchObject({ ok: true })
    expect(AppResultSchema.safeParse({ commandId: id, ok: false, error: 'No.' }).success).toBe(true)
    expect(
      methods['client.capabilities'].params.parse({ previewCapture: false, appTools: true }),
    ).toEqual({ previewCapture: false, appTools: true })
  })

  it('carries a ping and what became of it, never more than a notification shows', () => {
    const ping = { commandId: id, threadId: 't', action: 'ping', text: 'It is up.', why: 'ready' }
    expect(channels['app.command'].parse(ping)).toEqual(ping)
    expect(AppCommandSchema.safeParse({ ...ping, text: 'x'.repeat(PING_MAX + 1) }).success).toBe(
      false,
    )
    expect(AppCommandSchema.safeParse({ ...ping, text: '' }).success).toBe(false)
    expect(AppCommandSchema.safeParse({ ...ping, why: 'hello' }).success).toBe(false)
    expect(
      methods['app.result'].params.parse({ commandId: id, ok: true, ping: 'listed' }),
    ).toMatchObject({ ping: 'listed' })
  })
})
