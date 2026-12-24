import type { ChatSetup, HostMessage, SchedulesState } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
// The classic client's fake transport: it checks every answer and push against the real
// protocol, so what these tests feed the engine is what the server could send.
import { TestTransport, type TestRequestResolver } from '../lib/test-transport.js'
import { createConnection } from '../core/connection'
import type { Schedule } from '../core/dev'
import { createSchedulesService, NO_AGENT } from './service'

const SCHEDULE: Schedule = {
  id: 's1',
  projectPath: 'C:\\work\\app',
  name: 'Morning review',
  prompt: 'Review the open pull requests.',
  provider: 'codex',
  model: 'gpt-5.5',
  approval: 'auto',
  rule: { kind: 'daily', time: '09:00' },
  paused: false,
  createdAt: 1,
  nextRunAt: 2,
  lastRun: { outcome: 'started', dueAt: 1, at: 1, threadId: 't1' },
}

const SETUP: ChatSetup = { agent: 'codex', model: 'gpt-5.5', effort: 'high', mode: 'auto' }

function setup(resolver: TestRequestResolver, canRun = true) {
  const transport = new TestTransport(resolver)
  const connection = createConnection(transport)
  const said: SchedulesState[] = []
  const schedules = createSchedulesService({
    connection,
    emit: (message: HostMessage) => {
      if (message.type === 'schedules.state') said.push(message.schedules)
    },
    serverSetup: (chat) =>
      canRun
        ? { provider: 'codex', approval: chat.mode === 'full' ? 'full' : 'auto', model: chat.model }
        : undefined,
  })
  connection.connect()
  return {
    transport,
    schedules,
    said,
    last: () => said.at(-1)!,
    requests: () => transport.requests.map(({ method, params }) => ({ method, params })),
  }
}

const settle = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve()
}

describe('the schedules half of the engine', () => {
  it('lists the schedules in the window’s words', async () => {
    const t = setup(() => ({ schedules: [SCHEDULE] }))
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    expect(t.last()).toEqual({
      known: true,
      available: true,
      list: [
        {
          id: 's1',
          name: 'Morning review',
          prompt: 'Review the open pull requests.',
          cwd: 'C:\\work\\app',
          agent: 'codex',
          model: 'gpt-5.5',
          mode: 'auto',
          when: { kind: 'daily', time: '09:00' },
          paused: false,
          created: 1,
          next: 2,
          last: { outcome: 'started', due: 1, at: 1, chat: 't1' },
        },
      ],
    })
  })

  it('saves a draft with the server’s setup and the confirmation for full access', async () => {
    const t = setup((method, params) => {
      if (method === 'schedules.list') return { schedules: [] }
      if (method === 'schedules.save') {
        const { setup: saved } = params as { setup: Omit<Schedule, 'id' | 'paused' | 'createdAt'> }
        return { ...saved, id: 's2', paused: false, createdAt: 3 }
      }
      throw new Error(`unexpected ${method}`)
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    t.schedules.handle({
      type: 'schedules.save',
      draft: {
        name: 'Nightly',
        prompt: 'Run the tests.',
        cwd: 'C:\\work\\app',
        setup: { ...SETUP, mode: 'full' },
        when: { kind: 'weekdays', days: [1, 5], time: '22:00' },
        confirmFull: true,
      },
    })
    await Promise.resolve()
    expect(t.last().busy).toEqual({ action: 'save' })
    await settle()
    expect(t.requests()[1]).toEqual({
      method: 'schedules.save',
      params: {
        setup: {
          provider: 'codex',
          approval: 'full',
          model: 'gpt-5.5',
          projectPath: 'C:\\work\\app',
          name: 'Nightly',
          prompt: 'Run the tests.',
          rule: { kind: 'weekdays', days: [1, 5], time: '22:00' },
        },
        confirmFullAccess: true,
      },
    })
    expect(t.last().busy).toBeUndefined()
    expect(t.last().list.map((one) => one.id)).toEqual(['s2'])
  })

  it('keeps the effort, tier and account of a schedule edited on the same model', async () => {
    const kept: Schedule = {
      ...SCHEDULE,
      effort: 'high',
      serviceTier: 'priority',
      accountId: 'acc-2',
    }
    const t = setup((method, params) => {
      if (method === 'schedules.list') return { schedules: [kept] }
      if (method === 'schedules.save')
        return { ...(params as { setup: object }).setup, id: 's1', paused: false, createdAt: 1 }
      throw new Error(`unexpected ${method}`)
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    const save = (model: string) => {
      t.schedules.handle({
        type: 'schedules.save',
        draft: {
          id: 's1',
          name: 'Renamed',
          prompt: SCHEDULE.prompt,
          cwd: SCHEDULE.projectPath,
          // The chat box's effort now, not the schedule's.
          setup: { agent: 'codex', model, effort: 'low', mode: 'ask' },
          when: SCHEDULE.rule,
        },
      })
      return settle()
    }
    const saved = () => (t.requests().at(-1)!.params as { setup: object }).setup
    await save('gpt-5.5')
    expect(saved()).toMatchObject({
      name: 'Renamed',
      model: 'gpt-5.5',
      effort: 'high',
      serviceTier: 'priority',
      accountId: 'acc-2',
      approval: 'ask',
    })
    await save('gpt-6')
    expect(saved()).toMatchObject({ model: 'gpt-6' })
    expect(saved()).not.toHaveProperty('accountId')
  })

  it('says why a save could not happen', async () => {
    const t = setup(() => ({ schedules: [] }), false)
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    t.schedules.handle({
      type: 'schedules.save',
      draft: {
        name: 'Nightly',
        prompt: 'Run the tests.',
        cwd: 'C:\\work\\app',
        setup: SETUP,
        when: { kind: 'daily', time: '22:00' },
      },
    })
    await settle()
    expect(t.last().failed).toEqual({ action: 'save', error: NO_AGENT })
  })

  it('keeps a slow save waited for and its reason when a row is run or paused meanwhile', async () => {
    let refuse = (_error: Error) => {}
    const t = setup((method) => {
      if (method === 'schedules.list') return { schedules: [SCHEDULE] }
      if (method === 'schedules.save')
        return new Promise((_resolve, reject) => {
          refuse = reject
        })
      if (method === 'schedules.runNow') return { threadId: 't9' }
      if (method === 'schedules.setPaused') return { ...SCHEDULE, paused: true }
      throw new Error(`unexpected ${method}`)
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    t.schedules.handle({
      type: 'schedules.save',
      draft: {
        name: 'Nightly',
        prompt: 'Run the tests.',
        cwd: 'C:\\work\\app',
        setup: SETUP,
        when: { kind: 'daily', time: '22:00' },
      },
    })
    await settle()
    expect(t.last().busy).toEqual({ action: 'save' })
    // Rows stay usable while a new schedule is saved.
    t.schedules.handle({ type: 'schedules.run', id: 's1' })
    t.schedules.handle({ type: 'schedules.pause', id: 's1', paused: true })
    await settle()
    // The form still waits for its save.
    expect(t.last().busy).toEqual({ action: 'save' })
    expect(t.last().started).toEqual({ id: 's1', chat: 't9' })
    refuse(new Error('The project folder is gone.'))
    await settle()
    expect(t.last().busy).toBeUndefined()
    expect(t.last().failed).toEqual({ action: 'save', error: 'The project folder is gone.' })
    // Another action does not wipe the save's reason.
    t.schedules.handle({ type: 'schedules.pause', id: 's1', paused: false })
    await settle()
    expect(t.last().failed).toEqual({ action: 'save', error: 'The project folder is gone.' })
  })

  it('pauses, runs now and removes, and follows the server’s pushes', async () => {
    const t = setup((method) => {
      if (method === 'schedules.list') return { schedules: [SCHEDULE] }
      if (method === 'schedules.setPaused')
        return { ...SCHEDULE, paused: true, nextRunAt: undefined }
      if (method === 'schedules.runNow') return { threadId: 't9' }
      if (method === 'schedules.remove') return {}
      throw new Error(`unexpected ${method}`)
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    t.schedules.handle({ type: 'schedules.pause', id: 's1', paused: true })
    await settle()
    expect(t.last().list[0]).toMatchObject({ paused: true })
    expect(t.last().list[0]?.next).toBeUndefined()
    t.schedules.handle({ type: 'schedules.run', id: 's1' })
    await settle()
    expect(t.last().started).toEqual({ id: 's1', chat: 't9' })
    t.transport.emit('schedules.changed', { schedules: [{ ...SCHEDULE, name: 'Renamed' }] })
    await settle()
    expect(t.last().list[0]?.name).toBe('Renamed')
    t.schedules.handle({ type: 'schedules.remove', id: 's1' })
    await settle()
    expect(t.last().list).toEqual([])
  })

  it('says that the first read failed and reads again when asked', async () => {
    let up = false
    const t = setup(() => {
      if (!up) throw new Error('The server is busy.')
      return { schedules: [SCHEDULE] }
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    expect(t.last()).toMatchObject({
      known: false,
      failed: { action: 'read', error: 'The server is busy.' },
    })
    up = true
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    expect(t.last().known).toBe(true)
    expect(t.last().failed).toBeUndefined()
  })

  it('says there is nowhere to keep schedules on a server without them', async () => {
    const t = setup(() => {
      throw new Error('Unknown method: schedules.list')
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    expect(t.last()).toMatchObject({ known: true, available: false })
  })

  it('shows and saves steps, and keeps the effort of one whose agent stays', async () => {
    const stepped: Schedule = {
      ...SCHEDULE,
      steps: [
        { name: 'Fix', prompt: 'Fix it.' },
        { name: 'Check', prompt: 'Check it.', provider: 'codex', model: 'gpt-5.5', effort: 'high' },
      ],
      progress: { step: 2, of: 3, state: 'asking', threadId: 't1' },
    }
    const t = setup((method, params) => {
      if (method === 'schedules.list') return { schedules: [stepped] }
      if (method === 'schedules.save')
        return { ...(params as { setup: object }).setup, id: 's1', paused: false, createdAt: 1 }
      throw new Error(`unexpected ${method}`)
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    expect(t.last().list[0]).toMatchObject({
      steps: [
        { name: 'Fix', prompt: 'Fix it.' },
        { name: 'Check', prompt: 'Check it.', agent: 'codex', model: 'gpt-5.5' },
      ],
      progress: { step: 2, of: 3, state: 'asking', chat: 't1' },
    })
    t.schedules.handle({
      type: 'schedules.save',
      draft: {
        id: 's1',
        name: SCHEDULE.name,
        prompt: SCHEDULE.prompt,
        cwd: SCHEDULE.projectPath,
        setup: SETUP,
        when: { kind: 'webhook' },
        steps: [
          { name: 'Fix', prompt: 'Fix it well.', ask: true },
          { name: 'Check', prompt: 'Check it twice.', agent: 'codex', model: 'gpt-5.5' },
          { name: 'Tell', prompt: 'Write it up.', agent: 'codex', model: 'gpt-6' },
        ],
      },
    })
    await settle()
    expect((t.requests().at(-1)!.params as { setup: object }).setup).toMatchObject({
      rule: { kind: 'webhook' },
      steps: [
        { name: 'Fix', prompt: 'Fix it well.', ask: true },
        {
          name: 'Check',
          prompt: 'Check it twice.',
          provider: 'codex',
          model: 'gpt-5.5',
          effort: 'high',
        },
        { name: 'Tell', prompt: 'Write it up.', provider: 'codex', model: 'gpt-6' },
      ],
    })
  })

  it('takes a run on, ends it, and tells an address only to who asked for it', async () => {
    const t = setup((method) => {
      if (method === 'schedules.list') return { schedules: [SCHEDULE] }
      if (method === 'schedules.continueRun') return { ...SCHEDULE, name: 'Going on' }
      if (method === 'schedules.endRun') return { ...SCHEDULE, name: 'Ended' }
      if (method === 'schedules.webhook') return { url: 'http://127.0.0.1:4311/hooks/s1/x' }
      throw new Error(`unexpected ${method}`)
    })
    t.schedules.handle({ type: 'schedules.watch' })
    await settle()
    expect(t.last()).not.toHaveProperty('webhook')
    t.schedules.handle({ type: 'schedules.continueRun', id: 's1' })
    await settle()
    expect(t.last().list[0]?.name).toBe('Going on')
    t.schedules.handle({ type: 'schedules.endRun', id: 's1' })
    await settle()
    expect(t.last().list[0]?.name).toBe('Ended')
    t.schedules.handle({ type: 'schedules.webhook', id: 's1', renew: true })
    await settle()
    expect(t.requests().at(-1)).toEqual({
      method: 'schedules.webhook',
      params: { id: 's1', renew: true },
    })
    expect(t.last().webhook).toEqual({ id: 's1', url: 'http://127.0.0.1:4311/hooks/s1/x' })
  })
})
