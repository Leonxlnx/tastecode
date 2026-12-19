import { describe, expect, it } from 'vitest'
import { CapabilitiesSchema } from './domain.js'
import { methods } from './protocol.js'

describe('limit reset in the engine', () => {
  it('is a capability an engine declares with the arguments that open its dialog', () => {
    const field = CapabilitiesSchema.shape.limitResetCommand
    expect(field.parse(undefined)).toBeUndefined()
    expect(field.parse({ args: ['/limit-reset'] })).toEqual({ args: ['/limit-reset'] })
    expect(field.safeParse({ args: [] }).success).toBe(false)
    expect(field.safeParse({ args: [''] }).success).toBe(false)
  })
  it('is opened by a method that names the account and the terminal size, nothing else', () => {
    const open = methods['usage.openLimitReset']
    expect(open.params.parse({ provider: 'claude-code', columns: 100, rows: 30 })).toEqual({
      provider: 'claude-code',
      columns: 100,
      rows: 30,
    })
    expect(
      open.params.safeParse({ provider: 'claude-code', columns: 100, rows: 30, command: 'x' })
        .success,
    ).toBe(true)
    expect(
      open.params.parse({ provider: 'claude-code', columns: 100, rows: 30, command: 'x' }),
    ).not.toHaveProperty('command')
    expect(open.result.parse({ terminalId: 't1' })).toEqual({ terminalId: 't1' })
  })
})
