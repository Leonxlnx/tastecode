import type {
  ChatImportChat,
  ChatImportJob,
  ChatImportScan,
  ProfileStats,
  ProviderId,
  Schedule,
  ScheduleSetup,
} from '@harness/contracts'
import { DEMO_PROJECTS, demoJoin, type DemoPlatform } from './demo-data.js'

/** What Import chats and Schedules show in the design sandbox: made up, kept in memory. */

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

const TITLES = [
  'Fix the login redirect',
  'Why is the first paint slow on a cold start',
  'Rename the settings routes',
  'Draft the release notes',
  'Sort the sidebar by last activity',
  'Move the search index into a worker so typing never waits for it',
  'Dark mode for the invoice PDF',
  'Tests for the date picker',
]

/** The profile's totals: half a year of chats, quieter on weekends, with a few days off. */
export function demoProfile(now: number): ProfileStats {
  const days: ProfileStats['days'] = []
  for (let back = 180; back >= 0; back -= 1) {
    const at = new Date(now - back * DAY)
    const weekend = at.getUTCDay() % 6 === 0
    const turns = back % 23 > 19 ? 0 : Math.round((weekend ? 3 : 14) * (1 + Math.sin(back * 0.7)))
    if (turns > 0) days.push({ date: at.toISOString().slice(0, 10), turns })
  }
  const turns = days.reduce((sum, day) => sum + day.turns, 0)
  return {
    chats: 214,
    firstChatAt: now - 180 * DAY,
    turns,
    messages: turns + 96,
    tokens: { input: 48_200_000, output: 3_900_000 },
    days,
    sources: [
      { provider: 'claude-code', chats: 131, turns: Math.round(turns * 0.6), tokens: 33_400_000 },
      { provider: 'codex', chats: 62, turns: Math.round(turns * 0.3), tokens: 14_800_000 },
      { provider: 'grok', chats: 21, turns: Math.round(turns * 0.1), tokens: 3_900_000 },
    ],
    models: [],
  }
}

export type DemoWorld = {
  platform: DemoPlatform
  home: string
  now: () => number
}

/** The chats two other agents saved on this computer, in three folders. */
export class DemoImports {
  readonly #folders: ChatImportScan['folders']
  #chats: ChatImportChat[]
  #job: ChatImportJob | undefined

  constructor({ platform, home, now }: DemoWorld) {
    this.#folders = ['website', 'invoices', 'field-notes'].map((name) => ({
      path: demoJoin(platform, home, 'code', name),
      name,
      label: `~/code/${name}`,
      isProject: name === 'website',
      missing: name === 'field-notes',
    }))
    const at = now()
    const from = (source: ProviderId, count: number, everyDays: number): ChatImportChat[] =>
      Array.from({ length: count }, (_, i) => {
        const updatedAt = at - (i + 1) * everyDays * DAY
        return {
          id: `${source}:${i}`,
          source,
          title: TITLES[i % TITLES.length]!,
          folder: this.#folders[i % this.#folders.length]!.path,
          provider: source,
          createdAt: updatedAt - 2 * HOUR,
          updatedAt,
          continuation: 'session',
          imported: false,
        }
      })
    this.#chats = [...from('claude-code', 38, 2), ...from('codex', 11, 5)]
  }

  scan(): ChatImportScan {
    return {
      sources: [
        { id: 'claude-code', name: 'Claude Code', provider: 'claude-code', state: 'ready' },
        { id: 'codex', name: 'Codex', provider: 'codex', state: 'ready' },
        { id: 'grok', name: 'Grok', provider: 'grok', state: 'ready' },
      ],
      chats: this.#chats,
      folders: this.#folders,
      ...(this.#job ? { job: this.#job } : {}),
    }
  }

  start(ids: readonly string[]): ChatImportJob {
    this.#job = {
      state: 'running',
      done: 0,
      total: ids.length,
      imported: 0,
      failed: 0,
      projects: [],
    }
    this.#left = [...ids]
    return this.#job
  }

  #left: string[] = []

  /** Brings in the next few; the job as it stands then, or nothing when none is running. */
  step(count: number, stop = false): ChatImportJob | undefined {
    if (this.#job?.state !== 'running') return undefined
    const now = new Set(stop ? [] : this.#left.splice(0, count))
    this.#chats = this.#chats.map((chat) => (now.has(chat.id) ? { ...chat, imported: true } : chat))
    const over = stop || this.#left.length === 0
    this.#job = {
      ...this.#job,
      done: this.#job.done + now.size,
      imported: this.#job.imported + now.size,
      ...(over ? { state: 'finished' } : {}),
      ...(stop ? { stopped: true } : {}),
    }
    return this.#job
  }
}

/** Three scheduled chats: one that ran, one that was skipped, one that is paused. */
export class DemoSchedules {
  #list: Schedule[]
  readonly #now: () => number

  constructor({ platform, home, now }: DemoWorld) {
    this.#now = now
    const [first, second] = DEMO_PROJECTS
    const at = now()
    const setup = { provider: 'claude-code', approval: 'ask' } as const
    this.#list = [
      {
        ...setup,
        id: 'demo-daily',
        projectPath: demoJoin(platform, home, 'code', first!.name),
        name: 'Morning summary',
        prompt: 'Sum up what changed yesterday and what is still open.',
        rule: { kind: 'daily', time: '09:00' },
        paused: false,
        createdAt: at - 12 * DAY,
        nextRunAt: at + 7 * HOUR,
        lastRun: {
          outcome: 'started',
          dueAt: at - 17 * HOUR,
          at: at - 17 * HOUR,
          threadId: first!.chats[0]!.id,
        },
      },
      {
        ...setup,
        id: 'demo-weekly',
        projectPath: demoJoin(platform, home, 'code', first!.name),
        name: 'Look for outdated packages',
        prompt: 'List the packages with a newer version and what changed in each.',
        rule: { kind: 'weekdays', days: [1, 4], time: '14:30' },
        paused: false,
        createdAt: at - 30 * DAY,
        nextRunAt: at + 3 * DAY,
        lastRun: { outcome: 'skipped', dueAt: at - DAY, at: at - DAY, reason: 'late' },
      },
      {
        ...setup,
        id: 'demo-paused',
        projectPath: demoJoin(platform, home, 'code', second!.name),
        name: 'Check every page for broken links',
        prompt: 'Open every page and list the links that lead nowhere.',
        rule: { kind: 'daily', time: '18:00' },
        paused: true,
        createdAt: at - 3 * DAY,
      },
    ]
  }

  list(): Schedule[] {
    return this.#list
  }

  save(id: string | undefined, setup: ScheduleSetup): Schedule {
    const was = this.#list.find((one) => one.id === id)
    const next: Schedule = {
      ...setup,
      id: was?.id ?? `demo-schedule-${this.#list.length}-${this.#now()}`,
      paused: was?.paused ?? false,
      createdAt: was?.createdAt ?? this.#now(),
      ...(setup.rule.kind === 'webhook' ? {} : { nextRunAt: this.#now() + DAY }),
      ...(was?.lastRun ? { lastRun: was.lastRun } : {}),
    }
    this.#list = was
      ? this.#list.map((one) => (one.id === next.id ? next : one))
      : [...this.#list, next]
    return next
  }

  setPaused(id: string, paused: boolean): Schedule | undefined {
    this.#list = this.#list.map((one) => {
      if (one.id !== id) return one
      const { nextRunAt: _next, ...rest } = one
      return paused ? { ...rest, paused } : { ...rest, paused, nextRunAt: this.#now() + DAY }
    })
    return this.#list.find((one) => one.id === id)
  }

  remove(id: string): void {
    this.#list = this.#list.filter((one) => one.id !== id)
  }
}
