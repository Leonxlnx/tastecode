/// <reference types="node" />
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  available,
  cleanUp,
  createPhone,
  credentials,
  heard,
  HOME_ADDRESS,
  plug,
  kept,
  programs,
  project,
  startComputer,
  TAILSCALE_ADDRESS,
  type Computer,
  type Phone,
} from './computer.test-support'

/**
 * The phone app against the computer's whole server, from the pairing code to the answer on the
 * screen: what gets lost or comes twice between the two shows only here. It needs the desktop
 * workspace's packages beside the phone's own.
 */
vi.mock('../../../server/src/credentials', () => credentials)
// It reads the folders of this computer's own programs from the system and puts them on PATH.
vi.mock('../../../../packages/proc/dist/desktop-path', async (original) => ({
  ...(await original<object>()),
  applyDesktopPath: () => process.env['PATH'],
  refreshWindowsPath: async () => undefined,
}))

let first: Phone
let second: Phone
let computer: Computer

const until = (check: () => void, timeout = 20_000) => vi.waitFor(check, { timeout, interval: 20 })
const open = (phone: Phone) =>
  until(() => expect(phone.connection.status.get()).toMatchObject({ phase: 'open' }))
const devices = () =>
  (
    computer.said.findLast((one) => one.channel === 'phone.changed')?.data as never as {
      devices: Array<{ id: string; name: string; connected: boolean; path?: string }>
    }
  )?.devices ?? []

const choice = {
  projectPath: project,
  source: { provider: 'acp' as const, agent: 'kiro' },
  model: undefined,
  effort: undefined,
  approval: 'ask' as const,
  isolate: false,
}
type Session = Awaited<ReturnType<Phone['startChat']>>['session']
const messages = (session: Session, role: 'user' | 'assistant') =>
  session.state
    .get()
    .view.items.flatMap((item) =>
      item.type === 'message' && item.role === role ? [item.text?.trim() ?? ''] : [],
    )
const over = (session: Session) =>
  until(() => expect(session.state.get().view.running).toBe(false), 40_000)
const answered = async (session: Session, text: string) => {
  await until(() => expect(messages(session, 'assistant').at(-1)).toBe(text), 40_000)
  await over(session)
}
const counted = (to: number) => Array.from({ length: to }, (_, at) => `n${at + 1}`).join(' ')

describe.skipIf(!available)('a phone and its computer', { timeout: 90_000 }, () => {
  beforeAll(async () => {
    first = await createPhone('First phone')
    second = await createPhone('Second phone')
    computer = await startComputer()
  }, 90_000)
  afterAll(async () => {
    first?.connection.stop()
    second?.connection.stop()
    await computer?.close()
    cleanUp()
  }, 60_000)
  afterEach(() => {
    first.native.onSend(undefined)
    plug({})
  })

  it('has nothing to answer a phone until somebody turns it on', async () => {
    const status = (await computer.request('phone.status')) as {
      enabled: boolean
      listening: boolean
    }
    expect(status).toMatchObject({ available: true, enabled: false, listening: false })
  })

  it('pairs by the code, once, and takes no wrong or old one', async () => {
    const link = await computer.pairingLink()
    first.pairWith(link)
    await open(first)
    expect(kept().some((name) => name.startsWith('phone-link.server-key'))).toBe(true)
    await until(() =>
      expect(devices()).toMatchObject([{ name: 'First phone', connected: true, path: 'lan' }]),
    )
    // The same code again, and one that was cancelled.
    second.pairWith(link)
    await until(() =>
      expect(second.connection.status.get()).toMatchObject({
        phase: 'refused',
        code: 'pairing_expired',
      }),
    )
    const cancelled = await computer.pairingLink()
    await computer.request('phone.cancelPairing')
    second.pairWith(cancelled)
    await until(() => expect(second.connection.status.get().phase).toBe('refused'))
    expect(() => second.pairWith('tastecode://pair?p=nonsense')).toThrow()
    expect(devices()).toHaveLength(1)

    // One whose addresses were made anew while it was on screen still works.
    const shown = await computer.pairingLink()
    await computer.pairingLink()
    second.pairWith(shown)
    await open(second)
    await until(() => expect(devices().filter((one) => one.connected)).toHaveLength(2))
  })

  let session: Session
  let threadId: string
  it('starts a chat whose answer is there on both phones', async () => {
    ;({ session, threadId } = await first.startChat(choice, 'hello', []))
    await answered(session, 'Heard hello')
    expect(messages(session, 'user')).toEqual(['hello'])
    const other = second.sessions.acquire(threadId)
    await other.load()
    await session.send('again', [], {})
    await answered(session, 'Heard again')
    await answered(other, 'Heard again')
    expect(messages(other, 'user')).toEqual(['hello', 'again'])
  })

  it('loses and doubles nothing of an answer when the line drops in it', async () => {
    await session.send('count 400', [], {})
    await until(() => expect(messages(session, 'assistant').at(-1)).toContain('n40 '))
    first.native.drop()
    await until(() => expect(first.connection.status.get().phase).not.toBe('open'))
    await until(() => expect(messages(session, 'assistant').at(-1)).toContain('n150 '))
    first.native.drop()
    await answered(session, counted(400))
    expect(messages(session, 'user').filter((text) => text === 'count 400')).toHaveLength(1)
  })

  it('sends a message once when the line drops before or after it arrives', async () => {
    const sends = (frame: string) => frame.includes('thread.sendTurn')
    // It arrived, its answer did not: the phone finds out instead of sending it again.
    first.native.onSend((frame) => {
      if (!sends(frame)) return undefined
      first.native.onSend(undefined)
      return 'cut-after'
    })
    await session.send('arrived', [], {})
    await answered(session, 'Heard arrived')
    expect(heard().filter((text) => text === 'arrived')).toHaveLength(1)
    expect(messages(session, 'user').filter((text) => text === 'arrived')).toHaveLength(1)

    // It never arrived: the phone says so, and the next tap sends it.
    first.native.onSend((frame) => {
      if (!sends(frame)) return undefined
      first.native.onSend(undefined)
      return 'cut-before'
    })
    await expect(session.send('lost', [], {})).rejects.toThrow(/did not receive/)
    expect(messages(session, 'user')).not.toContain('lost')
    expect(heard()).not.toContain('lost')
    await open(first)
    await session.send('lost', [], {})
    await answered(session, 'Heard lost')
    expect(heard().filter((text) => text === 'lost')).toHaveLength(1)
  })

  it('answers an approval and a question, and stops what runs', async () => {
    await session.send('run', [], {})
    await until(() => expect(session.state.get().view.approvals).toHaveLength(1))
    await session.respondToApproval(session.state.get().view.approvals[0]!.id, 'approve')
    await answered(session, 'Ran it.')
    expect(session.state.get().view.approvals).toEqual([])

    await session.send('run', [], {})
    await until(() => expect(session.state.get().view.approvals).toHaveLength(1))
    await session.respondToApproval(session.state.get().view.approvals[0]!.id, 'deny')
    await answered(session, 'Left alone.')

    // The access chosen on the phone holds on the computer.
    await session.setApproval('full')
    await session.send('run', [], {})
    await answered(session, 'Ran it.')
    expect(session.state.get().view.approvals).toEqual([])
    await session.setApproval('ask')

    await session.send('ask', [], {})
    await until(() => expect(session.state.get().view.userInputs).toHaveLength(1))
    const input = session.state.get().view.userInputs[0]!
    await session.respondToUserInput(input.id, { [input.questions[0]!.id]: ['blue'] })
    await answered(session, 'You said blue')

    await session.send('wait', [], {})
    await until(() => expect(messages(session, 'assistant').at(-1)).toBe('Working'))
    await session.interrupt()
    await over(session)
  })

  it('sends a picture', async () => {
    const data =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const { path } = await first.connection.request('attachments.saveImage', {
      mimeType: 'image/png',
      data,
    })
    await session.send('look', [path], {})
    await answered(session, '1 picture')
  })

  it('opens a very long chat at its end and reads back to its start', async () => {
    const long = await first.startChat(choice, 'turn 0', [])
    for (let at = 1; at < 60; at += 1) {
      await answered(long.session, `Heard turn ${at - 1}`)
      await long.session.send(`turn ${at}`, [], {})
    }
    await answered(long.session, 'Heard turn 59')
    const other = second.sessions.acquire(long.threadId)
    await other.load()
    await until(() => expect(messages(other, 'assistant').at(-1)).toBe('Heard turn 59'))
    expect(other.state.get().olderCursor).toBeDefined()
    while (other.state.get().olderCursor) await other.loadOlder()
    expect(messages(other, 'user')).toEqual(Array.from({ length: 60 }, (_, at) => `turn ${at}`))
    second.sessions.release(long.threadId)
  })

  it('goes over to Tailscale away from home and back to the Wi-Fi by itself', async () => {
    plug({ tailscale: true })
    await until(() => expect(first.connection.pairing?.hosts).toContain(TAILSCALE_ADDRESS), 80_000)
    const { reach } = first.native
    reach.clear()
    reach.add(TAILSCALE_ADDRESS)
    first.native.drop()
    first.native.path({ wifi: false, cellular: true, network: 'away' })
    await until(() => expect(first.native.host()).toBe(TAILSCALE_ADDRESS))
    await open(first)
    await session.send('from afar', [], {})
    await answered(session, 'Heard from afar')
    await until(() =>
      expect(devices().find((one) => one.name === 'First phone')).toMatchObject({
        connected: true,
      }),
    )
    reach.add(HOME_ADDRESS)
    first.native.path({ wifi: true, cellular: false, network: 'home' })
    await until(() => expect(first.native.host()).toBe(HOME_ADDRESS), 30_000)
    await session.send('at home', [], {})
    await answered(session, 'Heard at home')
    expect(heard().filter((text) => text === 'at home')).toHaveLength(1)
  })

  it('has the whole answer after the computer slept in the middle of it', async () => {
    await session.send('count 300', [], {})
    await until(() => expect(messages(session, 'assistant').at(-1)).toContain('n30 '))
    // Nobody is told: the phone notices by itself that nothing answers any more.
    first.native.reach.clear()
    first.native.freeze(true)
    await until(() => expect(first.connection.status.get().phase).not.toBe('open'), 45_000)
    await new Promise((resolve) => setTimeout(resolve, 1_500))
    first.native.reach.add(HOME_ADDRESS)
    await open(first)
    await answered(session, counted(300))
  })

  it('notices within seconds that a message gets no answer', async () => {
    first.native.freeze(true)
    const sent = Date.now()
    await expect(session.send('into nothing', [], {})).rejects.toThrow(/did not receive/)
    expect(Date.now() - sent).toBeLessThan(25_000)
    await open(first)
  })

  it('finds a dead line at once when the app comes back to the front', async () => {
    await open(first)
    const before = first.native.attempts()
    first.native.freeze(true)
    first.turn('background')
    first.turn('active')
    // Sent before that shows: it stays with the person, and nothing is sent behind their back.
    await expect(session.send('too early', [], {})).rejects.toThrow(/did not receive/)
    expect(first.native.attempts()).toBeGreaterThan(before)
    await open(first)
    await session.send('awake', [], {})
    await answered(session, 'Heard awake')
    expect(heard()).not.toContain('too early')
  })

  it('cuts a phone off at once when it is taken away, and the other stays', async () => {
    const id = devices().find((one) => one.name === 'Second phone')!.id
    await computer.request('phone.removeDevice', { deviceId: id })
    await until(() =>
      expect(second.connection.status.get()).toMatchObject({
        phase: 'refused',
        code: 'not_paired',
      }),
    )
    await expect(second.connection.request('projects.list', {})).rejects.toThrow()
    await session.send('still here', [], {})
    await answered(session, 'Heard still here')
  })

  it('lets nobody in once it is turned off, and the same phone when it is on again', async () => {
    await computer.request('phone.setEnabled', { enabled: false })
    await until(() => expect(first.connection.status.get().phase).toBe('waiting'))
    await computer.request('phone.setEnabled', { enabled: true })
    first.connection.reconnectNow()
    await open(first)
    await session.send('back', [], {})
    await answered(session, 'Heard back')
  })

  it('started no agent of the computer the test runs on', () => {
    const agents = programs.started.filter(
      (line) => !/(?:^|[\\/])(?:git|taskkill|ps|powershell)(?:\.exe)? /i.test(line),
    )
    expect(agents.length).toBeGreaterThan(0)
    for (const line of agents) expect(line).toMatch(/phone-computer-[^\\/]+[\\/]bin[\\/]kiro-cli/i)
  })
})
