import type { Schedule, ScheduleSetup } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  keptTimeZone,
  nextDueAfter,
  projectUnavailable,
  SCHEDULE_LATE_LIMIT_MS,
  ScheduleBook,
  scheduledChatTitle,
  scheduledRunOptions,
  startScheduledRun,
  wallTimeInstant,
  type ScheduledRunServer,
  type ScheduleHost,
} from './schedules.js'

const ZONE = 'Europe/Berlin'
const HOUR = 60 * 60 * 1000
const MINUTE = 60 * 1000

/** A Berlin wall-clock time as an instant. */
function berlin(date: string, time: string): number {
  const [year = 0, month = 0, day = 0] = date.split('-').map(Number)
  const [hour = 0, minute = 0] = time.split(':').map(Number)
  return wallTimeInstant(ZONE, { year, month, day }, hour, minute)
}

const setup: ScheduleSetup = {
  projectPath: 'C:\\work\\app',
  name: 'Morning review',
  prompt: 'Review the open pull requests.',
  provider: 'codex',
  approval: 'ask',
  rule: { kind: 'daily', time: '09:00' },
}

class FakeHost implements ScheduleHost {
  clock = berlin('2026-12-18', '08:00')
  saved: string | undefined
  pushes: Schedule[][] = []
  missing: string | undefined
  limited = false
  busyThreads = new Set<string>()
  starts: { schedule: Schedule; title: string; at: number }[] = []
  failWith: Error | undefined
  /** Holds a start open until the test releases it. */
  gate: Promise<void> | undefined
  #count = 0

  now = () => this.clock
  timeZone = () => ZONE
  read = () => this.saved
  write = (value: string) => {
    this.saved = value
  }
  changed = (schedules: Schedule[]) => {
    this.pushes.push(schedules)
  }
  projectMissing = () => this.missing
  atLimit = () => this.limited
  busy = (threadId: string) => this.busyThreads.has(threadId)
  start = async (schedule: Schedule, title: string) => {
    this.starts.push({ schedule, title, at: this.clock })
    if (this.gate) await this.gate
    if (this.failWith) throw this.failWith
    this.#count += 1
    return `thread-${this.#count}`
  }
}

function only(book: ScheduleBook): Schedule {
  const [schedule] = book.list()
  if (!schedule) throw new Error('no schedule')
  return schedule
}

afterEach(() => {
  vi.useRealTimers()
})

describe('time rules', () => {
  it('finds the next daily, weekday and one-time run in the zone', () => {
    const friday0800 = berlin('2026-12-18', '08:00')
    expect(nextDueAfter({ kind: 'daily', time: '09:00' }, friday0800, ZONE)).toBe(
      berlin('2026-12-18', '09:00'),
    )
    expect(nextDueAfter({ kind: 'daily', time: '07:00' }, friday0800, ZONE)).toBe(
      berlin('2026-12-19', '07:00'),
    )
    // Monday and Wednesday from a Friday: the next Monday.
    expect(nextDueAfter({ kind: 'weekdays', days: [1, 3], time: '09:00' }, friday0800, ZONE)).toBe(
      berlin('2026-12-21', '09:00'),
    )
    // Friday itself, later today.
    expect(nextDueAfter({ kind: 'weekdays', days: [5], time: '09:00' }, friday0800, ZONE)).toBe(
      berlin('2026-12-18', '09:00'),
    )
    // Friday, but today's time has passed: a week later.
    expect(nextDueAfter({ kind: 'weekdays', days: [5], time: '07:00' }, friday0800, ZONE)).toBe(
      berlin('2026-12-25', '07:00'),
    )
    expect(
      nextDueAfter({ kind: 'once', date: '2026-12-18', time: '09:30' }, friday0800, ZONE),
    ).toBe(berlin('2026-12-18', '09:30'))
    expect(
      nextDueAfter({ kind: 'once', date: '2026-12-18', time: '07:30' }, friday0800, ZONE),
    ).toBeUndefined()
  })

  it('keeps a daily time on the wall clock across both daylight-saving changes', () => {
    // Spring forward: 2026-03-29, 02:00 becomes 03:00 in Berlin.
    const sat = nextDueAfter({ kind: 'daily', time: '09:00' }, berlin('2026-03-28', '10:00'), ZONE)
    expect(sat).toBe(Date.UTC(2026, 2, 29, 7, 0))
    expect(new Date(sat ?? 0).toISOString()).toBe('2026-03-29T07:00:00.000Z')
    // The day before it was 08:00 UTC: the run stays at 09:00 local time.
    expect(berlin('2026-03-28', '09:00')).toBe(Date.UTC(2026, 2, 28, 8, 0))
    // A time the clock skips runs as late as the skip, once.
    expect(
      nextDueAfter({ kind: 'daily', time: '02:30' }, berlin('2026-03-28', '12:00'), ZONE),
    ).toBe(Date.UTC(2026, 2, 29, 1, 30))
    // Fall back: 2026-10-25, 03:00 becomes 02:00. 02:30 happens twice; it runs once.
    const first = nextDueAfter(
      { kind: 'daily', time: '02:30' },
      berlin('2026-10-24', '12:00'),
      ZONE,
    )
    expect(first).toBe(Date.UTC(2026, 9, 25, 1, 30))
    const after = nextDueAfter({ kind: 'daily', time: '02:30' }, first ?? 0, ZONE)
    expect(after).toBe(Date.UTC(2026, 9, 26, 1, 30))
  })

  it('keeps the skipped and the repeated hour in zones behind UTC and on half hours too', () => {
    const at = (zone: string, day: [number, number, number], hour: number, minute: number) =>
      wallTimeInstant(zone, { year: day[0], month: day[1], day: day[2] }, hour, minute)
    // New York, 2027-03-14: 02:00 becomes 03:00, so 02:30 runs at 03:30 (07:30 UTC).
    expect(at('America/New_York', [2027, 3, 14], 2, 30)).toBe(Date.UTC(2027, 2, 14, 7, 30))
    expect(at('America/New_York', [2027, 3, 14], 1, 59)).toBe(Date.UTC(2027, 2, 14, 6, 59))
    expect(at('America/New_York', [2027, 3, 14], 3, 0)).toBe(Date.UTC(2027, 2, 14, 7, 0))
    // 2026-11-01: 02:00 becomes 01:00. 01:30 happens twice; it runs at the later one.
    expect(at('America/New_York', [2026, 11, 1], 1, 30)).toBe(Date.UTC(2026, 10, 1, 6, 30))
    expect(at('America/New_York', [2026, 11, 1], 0, 30)).toBe(Date.UTC(2026, 10, 1, 4, 30))
    expect(at('America/New_York', [2026, 11, 1], 2, 0)).toBe(Date.UTC(2026, 10, 1, 7, 0))
    // No change of the clock, half an hour off.
    expect(at('Asia/Kolkata', [2026, 12, 18], 9, 0)).toBe(Date.UTC(2026, 11, 18, 3, 30))
  })

  it('names the chat after the schedule and the day', () => {
    expect(scheduledChatTitle('Morning review', berlin('2026-12-18', '09:00'), ZONE)).toBe(
      'Morning review · Dec 18',
    )
  })
})

describe('ScheduleBook', () => {
  it('starts a new chat when a run is due, then waits for the next day', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const saved = book.save({ setup })
    expect(saved.nextRunAt).toBe(berlin('2026-12-18', '09:00'))
    host.clock = berlin('2026-12-18', '08:59')
    await book.check()
    expect(host.starts).toHaveLength(0)
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(host.starts[0]?.title).toBe('Morning review · Dec 18')
    const after = only(book)
    expect(after.lastRun).toEqual({
      outcome: 'started',
      dueAt: berlin('2026-12-18', '09:00'),
      at: berlin('2026-12-18', '09:00'),
      threadId: 'thread-1',
    })
    expect(after.nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    await book.check()
    expect(host.starts).toHaveLength(1)
  })

  it('runs a missed run once at the next start when it is not too late', async () => {
    const host = new FakeHost()
    new ScheduleBook(host).save({ setup })
    // The app was closed from 08:00 Friday to 14:00 Friday.
    host.clock = berlin('2026-12-18', '14:00')
    const book = new ScheduleBook(host)
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(only(book).lastRun).toMatchObject({
      outcome: 'started',
      dueAt: berlin('2026-12-18', '09:00'),
    })
    expect(only(book).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
  })

  it('skips a run that is too late and says so, then runs the next one', async () => {
    const host = new FakeHost()
    new ScheduleBook(host).save({ setup })
    host.clock = berlin('2026-12-18', '09:00') + SCHEDULE_LATE_LIMIT_MS + MINUTE
    const book = new ScheduleBook(host)
    await book.check()
    expect(host.starts).toHaveLength(0)
    expect(only(book).lastRun).toMatchObject({ outcome: 'skipped', reason: 'late' })
    expect(only(book).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
  })

  it('decides by the newest missed run, once, after days away', async () => {
    const host = new FakeHost()
    new ScheduleBook(host).save({ setup })
    // Closed for three days; today's 09:00 is two hours ago.
    host.clock = berlin('2026-12-21', '11:00')
    const book = new ScheduleBook(host)
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(only(book).lastRun).toMatchObject({ dueAt: berlin('2026-12-21', '09:00') })
  })

  it('never starts a run while the previous run is still working', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    host.busyThreads.add('thread-1')
    host.clock = berlin('2026-12-19', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(only(book).lastRun).toMatchObject({ outcome: 'skipped', reason: 'running' })
    await expect(book.runNow(only(book).id)).rejects.toThrow('still working')
    // Once that chat is done, the next day runs again.
    host.busyThreads.clear()
    host.clock = berlin('2026-12-20', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(2)
  })

  it('refuses a second run while the first is still starting its chat', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    let release = () => {}
    host.gate = new Promise((resolve) => {
      release = resolve
    })
    const first = book.runNow(id)
    await expect(book.runNow(id)).rejects.toThrow('still working')
    release()
    await expect(first).resolves.toBe('thread-1')
    expect(host.starts).toHaveLength(1)
  })

  it('starts nothing while paused and does not catch up after resuming', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    expect(book.setPaused(id, true).nextRunAt).toBeUndefined()
    host.clock = berlin('2026-12-18', '09:30')
    await book.check()
    expect(host.starts).toHaveLength(0)
    expect(book.setPaused(id, false).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    await book.check()
    expect(host.starts).toHaveLength(0)
  })

  it('runs a paused schedule by hand without changing its next run', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    book.setPaused(id, true)
    await expect(book.runNow(id)).resolves.toBe('thread-1')
    expect(only(book)).toMatchObject({ paused: true, lastRun: { manual: true } })
    expect(only(book).nextRunAt).toBeUndefined()
  })

  it('forgets a deleted schedule, also when it was deleted while its run started', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    let release = () => {}
    host.gate = new Promise((resolve) => {
      release = resolve
    })
    host.clock = berlin('2026-12-18', '09:00')
    const checking = book.check()
    book.remove(id)
    release()
    await checking
    expect(book.list()).toEqual([])
    host.clock = berlin('2026-12-19', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(new ScheduleBook(host).list()).toEqual([])
  })

  it('does not start a run twice when the app stopped while it was starting', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    host.gate = new Promise(() => {})
    host.clock = berlin('2026-12-18', '09:00')
    void book.check()
    await Promise.resolve()
    expect(host.starts).toHaveLength(1)
    // The process ends here; the next start reads what was written.
    book.dispose()
    host.gate = undefined
    host.clock = berlin('2026-12-18', '09:05')
    const restarted = new ScheduleBook(host)
    await restarted.check()
    expect(host.starts).toHaveLength(1)
    expect(only(restarted).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
  })

  it('skips a run whose account is at its limit instead of queueing it', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    host.limited = true
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    host.clock = berlin('2026-12-18', '12:00')
    await book.check()
    expect(host.starts).toHaveLength(0)
    expect(only(book).lastRun).toMatchObject({ outcome: 'skipped', reason: 'limit' })
    // The limit reset: the next day runs, and the skipped one does not come back.
    host.limited = false
    host.clock = berlin('2026-12-19', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(only(book).lastRun).toMatchObject({ dueAt: berlin('2026-12-19', '09:00') })
  })

  it('starts nothing once the app is quitting', async () => {
    vi.useFakeTimers({ now: berlin('2026-12-18', '08:00') })
    const host = new FakeHost()
    host.now = () => Date.now()
    const book = new ScheduleBook(host)
    book.save({ setup })
    book.start(0)
    book.dispose()
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    await book.check()
    expect(host.starts).toHaveLength(0)
    expect(() => book.save({ setup })).toThrow('quitting')
    await expect(book.runNow(only(book).id)).rejects.toThrow('quitting')
  })

  it('skips a run in a project whose folder is gone', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    host.missing = "The project's folder is gone."
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(0)
    expect(only(book).lastRun).toMatchObject({ outcome: 'skipped', reason: 'folderMissing' })
  })

  it('records a chat that could not start and tries again next time', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    host.failWith = new Error('Codex is not installed.')
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    expect(only(book).lastRun).toMatchObject({
      outcome: 'skipped',
      reason: 'error',
      detail: 'Codex is not installed.',
    })
    host.failWith = undefined
    host.clock = berlin('2026-12-19', '09:00')
    await book.check()
    expect(only(book).lastRun).toMatchObject({ outcome: 'started' })
  })

  it('runs a one-time schedule once and then has no next run', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup: { ...setup, rule: { kind: 'once', date: '2026-12-18', time: '10:00' } } })
    host.clock = berlin('2026-12-18', '10:00')
    await book.check()
    host.clock = berlin('2026-12-19', '10:00')
    await book.check()
    expect(host.starts).toHaveLength(1)
    expect(only(book).nextRunAt).toBeUndefined()
    expect(() =>
      book.save({ setup: { ...setup, rule: { kind: 'once', date: '2026-12-17', time: '10:00' } } }),
    ).toThrow('already passed')
  })

  it('needs a confirmation for full access', () => {
    const book = new ScheduleBook(new FakeHost())
    expect(() => book.save({ setup: { ...setup, approval: 'full' } })).toThrow(
      'Confirm full access',
    )
    expect(
      book.save({ setup: { ...setup, approval: 'full' }, confirmFullAccess: true }).approval,
    ).toBe('full')
  })

  it('never reaches full access by an edit without confirming it again', () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    const written = host.saved
    expect(() => book.save({ id, setup: { ...setup, approval: 'full' } })).toThrow(
      'Confirm full access',
    )
    expect(only(book).approval).toBe('ask')
    expect(host.saved).toBe(written)
    // A full-access schedule changed in any other way is confirmed again, too.
    book.save({ id, setup: { ...setup, approval: 'full' }, confirmFullAccess: true })
    expect(() =>
      book.save({ id, setup: { ...setup, approval: 'full', name: 'Evening review' } }),
    ).toThrow('Confirm full access')
    expect(only(book).name).toBe('Morning review')
    // Lowering the access needs no confirmation.
    expect(book.save({ id, setup }).approval).toBe('ask')
  })

  it('records nothing and writes nothing when the app quits while a run starts', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    let release = () => {}
    host.gate = new Promise((resolve) => (release = resolve))
    host.clock = berlin('2026-12-18', '09:00')
    const checking = book.check()
    await vi.waitFor(() => expect(host.starts).toHaveLength(1))
    const written = host.saved
    book.dispose()
    release()
    await checking
    expect(host.saved).toBe(written)
    expect(book.list()[0]?.lastRun).toBeUndefined()
  })

  it('keeps the last run and the id when a schedule is changed', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    const changed = book.save({
      id,
      setup: { ...setup, name: 'Evening review', rule: { kind: 'daily', time: '18:00' } },
    })
    expect(changed).toMatchObject({ id, name: 'Evening review', lastRun: { threadId: 'thread-1' } })
    expect(changed.nextRunAt).toBe(berlin('2026-12-18', '18:00'))
    expect(host.pushes.at(-1)).toEqual([changed])
  })

  it('wakes itself when a run is due', async () => {
    vi.useFakeTimers({ now: berlin('2026-12-18', '08:58') })
    const host = new FakeHost()
    host.now = () => Date.now()
    const book = new ScheduleBook(host)
    book.save({ setup })
    book.start(0)
    await vi.advanceTimersByTimeAsync(MINUTE)
    expect(host.starts).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(MINUTE + 10)
    expect(host.starts).toHaveLength(1)
    book.dispose()
  })

  it('leaves out a saved schedule it cannot read and keeps the others', () => {
    const host = new FakeHost()
    new ScheduleBook(host).save({ setup })
    const stored = JSON.parse(host.saved ?? '{}') as { version: 1; entries: unknown[] }
    stored.entries.push({ schedule: { id: 'broken' } })
    host.saved = JSON.stringify(stored)
    expect(new ScheduleBook(host).list()).toHaveLength(1)
    host.saved = 'not json'
    expect(new ScheduleBook(host).list()).toEqual([])
  })
})

describe('a project that can take a run', () => {
  const deps = (folders: string[]) => ({
    projects: [{ path: 'C:\\work\\app' }],
    resolve: (path: string) => path.toLowerCase(),
    isDirectory: (path: string) => {
      if (!folders.includes(path)) throw new Error('ENOENT')
      return true
    },
  })

  it('is one still in the list whose folder is there', () => {
    expect(projectUnavailable('C:\\WORK\\APP', deps(['c:\\work\\app']))).toBeUndefined()
  })

  it('is not one removed from the list, even with its folder still there', () => {
    expect(projectUnavailable('C:\\work\\other', deps(['c:\\work\\other']))).toBe(
      'The project was removed from the list.',
    )
  })

  it('is not one whose folder is gone or is a file', () => {
    expect(projectUnavailable('C:\\work\\app', deps([]))).toBe("The project's folder is gone.")
    expect(projectUnavailable('C:\\work\\app', { ...deps([]), isDirectory: () => false })).toBe(
      "The project's folder is gone.",
    )
  })
})

describe('starting a run', () => {
  const schedule: Schedule = {
    ...setup,
    approval: 'review',
    model: 'gpt-5.5',
    effort: 'high',
    accountId: 'work',
    id: 's1',
    paused: false,
    createdAt: 0,
  }

  function server(closingAt?: 'start' | 'prepared' | 'history') {
    const calls: string[] = []
    let closing = closingAt === 'start'
    const fake: ScheduledRunServer = {
      closing: () => closing,
      startThread: async (one, options) => {
        calls.push(`start ${one.provider} ${one.projectPath} ${JSON.stringify(options)}`)
        return { id: 't1' }
      },
      prepare: (threadId, _options, title) => {
        calls.push(`prepare ${threadId} ${title}`)
        if (closingAt === 'prepared') closing = true
      },
      loadHistory: async (threadId) => {
        calls.push(`history ${threadId}`)
        if (closingAt === 'history') closing = true
      },
      trackSubmission: (_threadId, submit) => submit(),
      submitTurn: async (threadId, text, attachments, options, clientId, origin) => {
        ids.push(clientId)
        const id = /^local:[0-9a-f-]{36}$/.test(clientId) ? 'fresh-id' : String(clientId)
        calls.push(
          `submit ${threadId} ${text} ${attachments.length} ${JSON.stringify(options)} ${id} ${origin}`,
        )
        return {}
      },
      retitle: (threadId, title) => calls.push(`retitle ${threadId} ${title}`),
    }
    return { fake, calls }
  }
  const ids: string[] = []

  it('starts the chat with exactly the schedule’s setup and sends its prompt as not the window', async () => {
    const { fake, calls } = server()
    await expect(startScheduledRun(fake, schedule, 'Morning review · Dec 18')).resolves.toBe('t1')
    expect(calls).toEqual([
      `start codex C:\\work\\app ${JSON.stringify({ model: 'gpt-5.5', effort: 'high', approval: 'review', accountId: 'work' })}`,
      'prepare t1 Morning review · Dec 18',
      'history t1',
      // `unknown`: the orchestrator takes any computer-use permission back for such a prompt.
      // A submission id: with it the server keeps the prompt as the chat's user message.
      `submit t1 Review the open pull requests. 0 ${JSON.stringify({ model: 'gpt-5.5', effort: 'high' })} fresh-id unknown`,
      'retitle t1 Morning review · Dec 18',
    ])
    expect(scheduledRunOptions(schedule)).not.toHaveProperty('computerUse')
  })

  it('sends each run’s prompt with an id of its own', async () => {
    ids.length = 0
    await startScheduledRun(server().fake, schedule, 'a')
    await startScheduledRun(server().fake, schedule, 'b')
    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
    // Only a message under such an id gets a restore point (the window's checkpoints).
    expect(ids.every((id) => id.startsWith('local:'))).toBe(true)
  })

  it('starts nothing, and prompts nothing, once the server is closing', async () => {
    for (const at of ['start', 'prepared', 'history'] as const) {
      const { fake, calls } = server(at)
      await expect(startScheduledRun(fake, schedule, 'x')).rejects.toThrow('quitting')
      expect(calls.some((call) => call.startsWith('submit'))).toBe(false)
      if (at === 'start') expect(calls).toEqual([])
    }
  })
})

describe('the time zone', () => {
  it('is not asked for by a start, nor while no schedule waits', async () => {
    vi.useFakeTimers({ now: berlin('2026-12-18', '08:00') })
    const host = new FakeHost()
    host.now = () => Date.now()
    const { id } = new ScheduleBook(host).save({ setup })
    const zone = vi.fn(() => ZONE)
    host.timeZone = zone

    // Reading the saved schedules and listing them holds up no window.
    const book = new ScheduleBook(host)
    expect(book.list()).toHaveLength(1)
    expect(zone).not.toHaveBeenCalled()
    book.setPaused(id, true)
    book.start(0)
    await vi.advanceTimersByTimeAsync(5 * MINUTE)
    expect(zone).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)

    // The first one that waits again is due as ever.
    book.setPaused(id, false)
    await vi.advanceTimersByTimeAsync(HOUR)
    expect(host.starts).toHaveLength(1)
    book.dispose()
  })

  it('is kept for a minute and asked again when the clock went back or slept', () => {
    let clock = 1_000_000
    const ask = vi.fn(() => ZONE)
    const zone = keptTimeZone(ask, () => clock)
    for (let index = 0; index < 5; index += 1) expect(zone()).toBe(ZONE)
    clock += MINUTE - 1
    zone()
    expect(ask).toHaveBeenCalledTimes(1)
    ask.mockReturnValue('Asia/Tokyo')
    clock += 1
    expect(zone()).toBe('Asia/Tokyo')
    clock -= 1
    zone()
    expect(ask).toHaveBeenCalledTimes(3)
    clock += 8 * HOUR
    zone()
    expect(ask).toHaveBeenCalledTimes(4)
  })
})

describe('a clock that went back', () => {
  it('works a daily time out again when the clock went back, also after a start', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    book.save({ setup })
    // A wrong clock, a month ahead: the run then counts as missed and moves on to that month.
    host.clock = berlin('2027-01-18', '12:00')
    await book.check()
    expect(only(book).nextRunAt).toBe(berlin('2027-01-19', '09:00'))
    // The clock is put right.
    host.clock = berlin('2026-12-18', '10:00')
    const reopened = new ScheduleBook(host)
    await reopened.check()
    expect(only(reopened).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    await book.check()
    expect(only(book).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    host.clock = berlin('2026-12-19', '09:00')
    const before = host.starts.length
    await book.check()
    expect(host.starts).toHaveLength(before + 1)
  })

  it('runs once on a day whose time comes again, also after a restart and a run by hand', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    await book.runNow(id)
    expect(host.starts).toHaveLength(2)
    // The clock was ahead at the start of the computer and is put right.
    host.clock = berlin('2026-12-18', '08:10')
    await book.check()
    expect(only(book).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    const again = new ScheduleBook(host)
    expect(only(again).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    again.setPaused(id, true)
    expect(again.setPaused(id, false).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    host.clock = berlin('2026-12-18', '09:00')
    await again.check()
    expect(host.starts).toHaveLength(2)
    host.clock = berlin('2026-12-19', '09:00')
    await again.check()
    expect(host.starts).toHaveLength(3)
    // A changed time is another plan for the day.
    host.clock = berlin('2026-12-19', '10:00')
    const later = again.save({ id, setup: { ...setup, rule: { kind: 'daily', time: '11:00' } } })
    expect(later.nextRunAt).toBe(berlin('2026-12-19', '11:00'))
  })

  it('keeps the day over when a schedule is edited but its times are not', async () => {
    const host = new FakeHost()
    const book = new ScheduleBook(host)
    const { id } = book.save({ setup })
    host.clock = berlin('2026-12-18', '09:00')
    await book.check()
    expect(host.starts).toHaveLength(1)
    host.clock = berlin('2026-12-18', '08:10')
    const renamed = book.save({ id, setup: { ...setup, name: 'Another name' } })
    expect(renamed.nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    // Also when it is edited again, after a restart, and while paused.
    const again = new ScheduleBook(host)
    again.setPaused(id, true)
    again.save({ id, setup: { ...setup, prompt: 'Something else.' } })
    expect(again.setPaused(id, false).nextRunAt).toBe(berlin('2026-12-19', '09:00'))
    host.clock = berlin('2026-12-18', '09:00')
    await again.check()
    expect(host.starts).toHaveLength(1)
    // Another time is another plan for the day.
    host.clock = berlin('2026-12-18', '08:10')
    const moved = again.save({ id, setup: { ...setup, rule: { kind: 'daily', time: '08:30' } } })
    expect(moved.nextRunAt).toBe(berlin('2026-12-18', '08:30'))
  })

  it('follows a change of time zone, and keeps a one-time run where it was', async () => {
    const host = new FakeHost()
    host.clock = berlin('2026-12-17', '23:00')
    const book = new ScheduleBook(host)
    book.save({ setup })
    const once = { kind: 'once', date: '2026-12-20', time: '09:00' } as const
    book.save({ setup: { ...setup, name: 'Once', rule: once } })
    // By name: the two were saved in the same millisecond, so the list's order is not fixed.
    expect(book.list().find((one) => one.name === setup.name)?.nextRunAt).toBe(
      berlin('2026-12-18', '09:00'),
    )
    // The computer moves to Tokyo: 09:00 there is 01:00 in Berlin, eight hours sooner.
    host.timeZone = () => 'Asia/Tokyo'
    host.clock = berlin('2026-12-17', '23:30')
    await book.check()
    const daily = book.list().find((one) => one.name === setup.name)
    expect(daily?.nextRunAt).toBe(berlin('2026-12-18', '01:00'))
    expect(book.list().find((one) => one.name === 'Once')?.nextRunAt).toBe(
      berlin('2026-12-20', '09:00'),
    )
  })
})
