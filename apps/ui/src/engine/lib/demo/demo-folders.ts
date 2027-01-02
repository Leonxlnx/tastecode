import type { Contexts, Context, ProjectFolder, ProjectFolders } from '@harness/contracts'
import type { DemoProject } from './demo-data.js'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

type Chat = DemoProject['chats'][number]
const chat = (id: string, title: string, provider: Chat['provider'], agoMs: number): Chat => ({
  id: `demo-${id}`,
  title,
  provider,
  model: provider === 'codex' ? 'gpt-5.6' : provider === 'grok' ? 'grok-4.7' : 'claude-opus-5-6',
  approval: 'auto',
  turns: [
    {
      prompt: `${title}, please.`,
      agoMs,
      durationMs: 42_000,
      items: [
        { type: 'message', role: 'assistant', text: 'Done. This is the sandbox: nothing ran.' },
      ],
    },
  ],
})
const project = (name: string, createdAgoMs: number, chats: Chat[]): DemoProject => ({
  name,
  branch: 'main',
  branches: ['main'],
  pinned: false,
  createdAgoMs,
  files: [{ path: 'README.md', content: `# ${name}\n` }],
  chats,
})

/** More projects than one wants in one list. */
export const DEMO_FOLDER_PROJECTS: readonly DemoProject[] = [
  project('bakery-shop', 30 * DAY, [
    chat('bakery-1', 'Add a pickup time to the order form', 'claude-code', 2 * HOUR),
    chat('bakery-2', 'Christmas opening hours', 'codex', 3 * DAY),
  ]),
  project('bakery-app', 28 * DAY, [
    chat('bakery-3', 'Push notice when bread is ready', 'claude-code', 5 * HOUR),
  ]),
  project('yoga-studio', 21 * DAY, [chat('yoga-1', 'Course calendar', 'grok', 2 * DAY)]),
  project('invoices', 60 * DAY, [chat('invoices-1', 'Export as PDF', 'codex', 6 * DAY)]),
  project('fitness-tracker', 12 * DAY, [
    chat('fitness-1', 'Weekly chart jumps on load', 'claude-code', 26 * HOUR),
  ]),
  project('notes-cli', 90 * DAY, [chat('notes-1', 'Search by tag', 'codex', 9 * DAY)]),
]

type Host = {
  at: (project: string) => string
  file: (project: string, file: string) => string
  foldersChanged: (all: ProjectFolders) => void
  contextsChanged: (all: Contexts) => void
}

/** The folders of the design sandbox and what agents are told there: made up, kept in memory. */
export class DemoFolders {
  #folders: ProjectFolder[] = []
  #places = new Map<string, string>()
  #contexts: Context[] = []
  #last = 0
  readonly #host: Host

  constructor(host: Host, filled: boolean) {
    this.#host = host
    if (!filled) return
    const make = (name: string, parentId?: string, look: { icon?: string; color?: string } = {}) =>
      this.#add({ name, ...(parentId ? { parentId } : {}), ...look }).id
    const clients = make('Clients', undefined, { color: 'blue' })
    const bakery = make('Bakery Huber', clients)
    const own = make('Own things')
    for (const [name, folder] of [
      ['bakery-shop', bakery],
      ['bakery-app', bakery],
      ['yoga-studio', clients],
      ['fitness-tracker', own],
      ['notes-cli', own],
    ] as const)
      this.#places.set(host.at(name), folder)
    const changedAt = Date.now() - 3 * DAY
    this.#contexts = [
      {
        place: { folderId: clients },
        text: 'Work for paying clients. Ask before anything goes live, and write every text on a page in German.',
        files: [],
        changedAt,
      },
      {
        place: { projectPath: host.at('bakery-shop') },
        text: 'The online shop of a small bakery in Graz. Customers order bread until 6 pm and pick it up the next morning.\n\nThe shop runs on Next.js and Stripe. Prices come from the spreadsheet, never from the code.',
        files: [host.file('bakery-shop', 'README.md'), host.file('bakery-shop', 'docs/prices.csv')],
        changedAt,
      },
    ]
  }

  list(): ProjectFolders {
    return {
      folders: this.#folders,
      places: [...this.#places].map(([projectPath, folderId]) => ({ projectPath, folderId })),
    }
  }

  save(asked: Omit<ProjectFolder, 'id' | 'createdAt'> & { id?: string }): ProjectFolder {
    const { id, name, icon, color, parentId } = asked
    const before = this.#folders.find((one) => one.id === id)
    const look = { ...(icon ? { icon } : {}), ...(color ? { color } : {}) }
    if (!before) {
      const made = this.#add({ name, ...(parentId ? { parentId } : {}), ...look })
      this.#tell()
      return made
    }
    const place = before.parentId === undefined ? {} : { parentId: before.parentId }
    const folder = { id: before.id, name, createdAt: before.createdAt, ...place, ...look }
    this.#folders = this.#folders.map((one) => (one === before ? folder : one))
    this.#tell()
    return folder
  }

  move(id: string, into: string | null, before?: string): void {
    const folder = this.#folders.find((one) => one.id === id)
    if (!folder) throw new Error('This folder is not there any more.')
    const { parentId: _, ...rest } = folder
    const others = this.#folders.filter((one) => one !== folder)
    const at = others.findIndex((one) => one.id === before)
    others.splice(at < 0 ? others.length : at, 0, {
      ...rest,
      ...(into === null ? {} : { parentId: into }),
    })
    this.#folders = others
    this.#tell()
  }

  place(projectPaths: readonly string[], into: string | null): void {
    for (const one of projectPaths)
      if (into === null) this.#places.delete(one)
      else this.#places.set(one, into)
    this.#tell()
  }

  remove(id: string): void {
    const gone = this.#folders.find((one) => one.id === id)
    if (!gone) return
    this.#folders = this.#folders.flatMap((one) => {
      if (one === gone) return []
      if (one.parentId !== id) return [one]
      const { parentId: _, ...rest } = one
      return [gone.parentId === undefined ? rest : { ...rest, parentId: gone.parentId }]
    })
    for (const [projectPath, folder] of this.#places)
      if (folder !== id) continue
      else if (gone.parentId === undefined) this.#places.delete(projectPath)
      else this.#places.set(projectPath, gone.parentId)
    this.#contexts = this.#contexts.filter(
      ({ place }) => !('folderId' in place && place.folderId === id),
    )
    this.#tell()
    this.#host.contextsChanged(this.contexts())
  }

  contexts(): Contexts {
    return { contexts: this.#contexts }
  }

  saveContext({ place, text, files }: Omit<Context, 'changedAt'>): void {
    if (/password|passwort/i.test(text))
      throw new Error(
        'This looks like it has a key or a password in it. Every agent would be told it, so it is not kept.',
      )
    const key = JSON.stringify(place)
    const others = this.#contexts.filter((one) => JSON.stringify(one.place) !== key)
    this.#contexts =
      text || files.length ? [...others, { place, text, files, changedAt: Date.now() }] : others
    this.#host.contextsChanged(this.contexts())
  }

  #add(folder: Omit<ProjectFolder, 'id' | 'createdAt'>): ProjectFolder {
    const made = { ...folder, id: `demo-folder-${(this.#last += 1)}`, createdAt: Date.now() }
    this.#folders = [...this.#folders, made]
    return made
  }

  #tell(): void {
    this.#host.foldersChanged(this.list())
  }
}
