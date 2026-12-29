import { expect, it, vi } from 'vitest'
import type { Connection } from '../link/connection'
import { Commands, matching, slashToken } from './commands'

const target = { provider: 'codex', projectPath: '/project' } as const
const skill = { name: 'plugin:review', description: 'Check changes', aliases: ['inspect'] }

it('recognizes only a slash word at the caret', () => {
  expect(slashToken('/')).toBe('')
  expect(slashToken('✅\n/plugin:r')).toBe('plugin:r')
  for (const text of ['https://site', 'a/b', '//', '/tmp/file', '/run ', '/run\n']) {
    expect(slashToken(text)).toBeUndefined()
  }
})

it('ranks names, aliases and descriptions and inserts the canonical desktop text', () => {
  const commands = [skill, { name: 'review', description: '' }]
  expect(matching(commands, 'REVIEW').map((c) => c.insert)).toEqual(['/review ', '/plugin:review '])
  expect(matching(commands, 'inspect')[0]?.insert).toBe('/plugin:review ')
  expect(matching(commands, 'changes')).toHaveLength(1)
  expect(matching(commands, 'unknown')).toEqual([])
})

it('shares loading reads and refreshes only for the matching changed push', async () => {
  let push!: (data: { provider: string; projectPath: string }) => void
  const changed = vi.fn()
  const request = vi
    .fn()
    .mockResolvedValueOnce({ commands: [], loading: true })
    .mockResolvedValueOnce({ commands: [skill], loading: false })
    .mockRejectedValueOnce(new Error('unsupported'))
  const commands = new Commands(
    {
      request,
      on: (_: string, callback: typeof push) => {
        push = callback
      },
    } as unknown as Connection,
    changed,
  )
  expect(await commands.list(target, '/')).toEqual({ commands: [], loading: true })
  push({ ...target, projectPath: '/other' })
  expect((await commands.list(target, '/r'))?.loading).toBe(true)
  expect(request).toHaveBeenCalledTimes(1)
  push(target)
  expect(changed).toHaveBeenCalledTimes(1)
  expect((await commands.list(target, '/r'))?.commands[0]?.insert).toBe('/plugin:review ')
  expect(await commands.list({ ...target, threadId: 'other' }, '/')).toBeNull()
})

it('discards a late loading reply after discovery has changed', async () => {
  let push!: (data: typeof target) => void
  let finish!: (value: unknown) => void
  const request = vi
    .fn()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    .mockResolvedValueOnce({ commands: [skill], loading: false })
  const commands = new Commands(
    {
      request,
      on: (_: string, callback: typeof push) => {
        push = callback
      },
    } as unknown as Connection,
    () => {},
  )
  const stale = commands.list(target, '/')
  push(target)
  const fresh = await commands.list(target, '/')
  finish({ loading: true, commands: [] })
  expect(await stale).toBeNull()
  expect(fresh?.commands[0]?.name).toBe(skill.name)
})
