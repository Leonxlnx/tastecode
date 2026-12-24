import type { Schedule, ScheduleSetup } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { AgentToolError, SaveScheduleArgsSchema } from './agent-tools-mcp.js'
import { ScheduleTools, type ScheduleToolsHost } from './schedule-tools.js'

const caller = { threadId: 'chat' }
const { signal } = new AbortController()

function fixture({ askWaitMs = 5_000 }: { askWaitMs?: number } = {}) {
  const schedules: Schedule[] = []
  const saves: Array<{ id?: string | undefined; confirmFullAccess?: boolean | undefined }> = []
  const asked: Array<{ threadId: string; reason: string; answer: (allowed: boolean) => void }> = []
  const chat: NonNullable<ReturnType<ScheduleToolsHost['chat']>> = {
    projectPath: '/work/app',
    provider: 'claude-code',
    accountId: 'work',
    settings: { model: 'opus', effort: 'high' },
    approval: 'auto',
    planning: false,
  }
  const host: ScheduleToolsHost = {
    book: {
      list: () => schedules,
      save: ({ id, setup, confirmFullAccess }) => {
        saves.push({ id, confirmFullAccess })
        const saved: Schedule = {
          ...setup,
          id: id ?? `s${schedules.length + 1}`,
          paused: false,
          createdAt: 1,
        }
        const at = schedules.findIndex((one) => one.id === saved.id)
        if (at === -1) schedules.push(saved)
        else schedules[at] = saved
        return saved
      },
      remove: (id) => {
        schedules.splice(
          schedules.findIndex((one) => one.id === id),
          1,
        )
      },
    },
    chat: (threadId) => (threadId === 'chat' ? chat : undefined),
    sameProject: (a, b) => a === b,
    sourceName: (provider) => (provider === 'claude-code' ? 'Claude Code' : 'Codex'),
    ask: (threadId, reason) => {
      let answer: (allowed: boolean) => void = () => {}
      const answered = new Promise<boolean>((resolve) => (answer = resolve))
      asked.push({ threadId, reason, answer })
      return { id: 'ask', answered, withdraw: () => answer(false) }
    },
    log: () => {},
  }
  const tools = new ScheduleTools(host, { askWaitMs })
  return { tools, schedules, saves, asked, chat }
}

const args = SaveScheduleArgsSchema.parse({
  name: 'Nightly',
  prompt: 'Run the tests.',
  when: { kind: 'weekdays', days: [5, 1], time: '22:00' },
  steps: [
    { name: 'Fix', prompt: 'Fix what failed.' },
    { name: 'Ship', prompt: 'Release it.', ask_first: true, provider: 'codex', model: 'gpt' },
  ],
})

describe('schedules an agent asks for', () => {
  it('are saved with the chat’s own setup once the user allows it', async () => {
    const f = fixture()
    const saving = f.tools.save(caller, args, signal)
    await Promise.resolve()
    expect(f.schedules).toEqual([])
    expect(f.asked[0]!.reason).toBe(
      [
        'Save a schedule: "Nightly", every Monday, Friday at 22:00, with Claude Code (opus), with automatic access.',
        'It sends: Run the tests.',
        'Then step 2, "Fix": Fix what failed.',
        'Then step 3, "Ship" with Codex, after asking you: Release it.',
      ].join('\n\n'),
    )
    f.asked[0]!.answer(true)
    await expect(saving).resolves.toMatchObject({
      status: 'saved',
      schedule: { schedule_id: 's1', agent: 'Claude Code', access: 'auto' },
    })
    expect(f.schedules[0]).toMatchObject({
      projectPath: '/work/app',
      provider: 'claude-code',
      accountId: 'work',
      model: 'opus',
      effort: 'high',
      approval: 'auto',
      steps: [
        { name: 'Fix', prompt: 'Fix what failed.' },
        { name: 'Ship', prompt: 'Release it.', ask: true, provider: 'codex', model: 'gpt' },
      ],
    })
    // What the agent reads names no account, folder or address.
    const listed = JSON.stringify(await f.tools.list(caller))
    expect(listed).toContain('"ask_first":true')
    expect(listed).not.toContain('/work/app')
    expect(listed).not.toContain('"work"')
  })

  it('are not saved on a no, in a plan, or for another chat’s project', async () => {
    const f = fixture()
    const saving = f.tools.save(caller, args, signal)
    f.asked[0]!.answer(false)
    await expect(saving).resolves.toMatchObject({ status: 'declined' })
    expect(f.schedules).toEqual([])
    f.chat.planning = true
    await expect(f.tools.save(caller, args, signal)).rejects.toThrow('only plans')
    f.chat.planning = false
    f.schedules.push({
      projectPath: '/elsewhere',
      name: 'Theirs',
      prompt: 'x',
      provider: 'codex',
      approval: 'ask',
      rule: { kind: 'daily', time: '09:00' },
      id: 'theirs',
      paused: false,
      createdAt: 1,
    })
    await expect(f.tools.save(caller, { ...args, schedule_id: 'theirs' }, signal)).rejects.toThrow(
      'No schedule of this project',
    )
    await expect(f.tools.remove(caller, { schedule_id: 'theirs' }, signal)).rejects.toThrow(
      AgentToolError,
    )
    expect(await f.tools.list(caller)).toMatchObject({ schedules: [] })
    await expect(f.tools.list({ threadId: 'gone' })).rejects.toThrow('closed')
  })

  it('wait for the answer past the tool call, one question at a time', async () => {
    const f = fixture({ askWaitMs: 5 })
    await expect(f.tools.save(caller, args, signal)).resolves.toMatchObject({
      status: 'waiting_for_user',
    })
    await expect(f.tools.save(caller, args, signal)).rejects.toThrow('has not answered')
    f.asked[0]!.answer(true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(f.schedules).toHaveLength(1)
    await expect(f.tools.remove(caller, { schedule_id: 's1' }, signal)).resolves.toMatchObject({
      status: 'waiting_for_user',
    })
    expect(f.schedules).toHaveLength(1)
    f.asked[1]!.answer(true)
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(f.schedules).toEqual([])
  })

  it('keep the agent and access of one that is changed, and say what full access means', async () => {
    const f = fixture()
    const existing: ScheduleSetup = {
      projectPath: '/work/app',
      name: 'Morning',
      prompt: 'Review.',
      provider: 'codex',
      model: 'gpt',
      approval: 'full',
      rule: { kind: 'daily', time: '09:00' },
    }
    f.schedules.push({ ...existing, id: 's9', paused: false, createdAt: 1 })
    const { steps: _steps, ...plain } = args
    const saving = f.tools.save(caller, { ...plain, schedule_id: 's9' }, signal)
    await Promise.resolve()
    expect(f.asked[0]!.reason).toContain('Change the schedule "Morning"')
    expect(f.asked[0]!.reason).toContain('with Codex (gpt), with full access and nobody watching')
    f.asked[0]!.answer(true)
    await saving
    expect(f.saves).toEqual([{ id: 's9', confirmFullAccess: true }])
    expect(f.schedules[0]).toMatchObject({ provider: 'codex', approval: 'full', name: 'Nightly' })
  })
})
