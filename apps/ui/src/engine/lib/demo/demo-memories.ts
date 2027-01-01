import type { Memories, Memory } from '@harness/contracts'
import { DEMO_PROJECTS, demoJoin, type DemoPlatform } from './demo-data.js'

/** What there is at first. full: no room left in the first project, and a sentence as long as one can be. */
export type DemoKept = 'none' | 'full'
export const DEMO_KEPT: readonly DemoKept[] = ['none', 'full']

const MAX = 20
const EVERYWHERE = ['Keep answers short.', 'Write dates like 31 Dec 2026.', 'No emojis.']
const HERE = [
  'Write code and commits in English.',
  'Use pnpm, never npm.',
  'Releases go out on Thursdays.',
  'Colors come from the tokens file, never typed in by hand.',
]
const WEBSITE = ['The tone is calm, no buzzwords.', 'The shop opens on 3 February.']
/** A project whose folder is not there any more. */
const GONE = ['old-landing-page', 'Ask before you change the prices.'] as const
const MORE = [
  'Ask before adding a new package.',
  'Look at every new screen at 560 px, too.',
  'Pictures for the website stay under 200 KB.',
  'Every pull request gets a screenshot, one in the dark look and one in the light one.',
  'Say what broke before you say how to fix it.',
  'Tests live beside the file they test.',
  'Name a branch after the issue it is for.',
  'Never skip a failing test.',
  'Explain big changes in two sentences first.',
  'The sidebar is called Sidebar, not Navigation.',
  'Server messages are logged in one line each.',
  'Use named exports.',
  'No abbreviations in names.',
  'Dates in the database are in UTC.',
  'Run the linter before you commit.',
]
/** 300 characters, the most one can have. */
const LONG =
  'When something fails, first say in a sentence what broke, then show the exact error and what you tried, and only after that propose a fix. Never hide a failing test, never mark one as skipped without asking me, and when the same thing fails twice in a row, stop and ask me before you try a third way.'

/** What the design sandbox remembers: made up, kept in memory. */
export class DemoMemories {
  #on = true
  #list: Memory[] = []
  #last = 0
  readonly #gone: string
  readonly #changed: (kept: Memories) => void

  constructor(
    host: { platform: DemoPlatform; home: string; changed: (kept: Memories) => void },
    which?: DemoKept,
  ) {
    const at = (name: string) => demoJoin(host.platform, host.home, 'code', name)
    this.#changed = host.changed
    this.#gone = at(GONE[0])
    if (which === 'none') return
    const [first, , website] = DEMO_PROJECTS.map((project) => at(project.name))
    for (const text of EVERYWHERE) this.#add(text)
    for (const text of which === 'full' ? [...HERE, ...MORE, LONG] : HERE) this.#add(text, first)
    for (const text of WEBSITE) this.#add(text, website)
    this.#add(GONE[1], this.#gone)
  }

  list(): Memories {
    return {
      on: this.#on,
      memories: this.#list.map((one) =>
        one.projectPath === this.#gone ? { ...one, folderGone: true as const } : one,
      ),
    }
  }

  save({ id, text, projectPath }: { id?: number; text: string; projectPath?: string }): Memory {
    const before = this.#list.find((one) => one.id === id)
    if (id !== undefined && !before) throw new Error('This one is not remembered any more.')
    if (!before && !this.#on) throw new Error('Memory is off. Turn it on first.')
    const beside = this.#list.filter((one) => one !== before && one.projectPath === projectPath)
    const same = beside.find((one) => one.text === text)
    if (!before && same) return same
    if (beside.length >= MAX && before?.projectPath !== projectPath)
      throw new Error(
        projectPath === undefined
          ? `There is room for ${MAX} that hold for every project. Remove one first.`
          : `There is room for ${MAX} in each project. Remove one first.`,
      )
    const place = projectPath === undefined ? {} : { projectPath }
    const kept = before
      ? { id: before.id, text, createdAt: before.createdAt, changedAt: Date.now(), ...place }
      : this.#add(text, projectPath)
    if (before) this.#list = this.#list.map((one) => (one === before ? kept : one))
    this.#changed(this.list())
    return kept
  }

  remove(id: number): void {
    this.#list = this.#list.filter((one) => one.id !== id)
    this.#changed(this.list())
  }

  setOn(on: boolean): void {
    this.#on = on
    this.#changed(this.list())
  }

  #add(text: string, projectPath?: string): Memory {
    const at = Date.now()
    const kept: Memory = {
      id: (this.#last += 1),
      text,
      createdAt: at,
      changedAt: at,
      ...(projectPath === undefined ? {} : { projectPath }),
    }
    this.#list = [...this.#list, kept]
    return kept
  }
}

/** What a message wants kept: "remember: no em dashes", "from now on, in every project, …". */
export function askedToKeep(prompt: string): { text: string; everywhere: boolean } | undefined {
  const said = /^(?:please )?(?:remember|from now on)(?: that)?[:,]?\s+(.{3,300})$/i.exec(
    prompt.trim(),
  )?.[1]
  if (!said) return undefined
  const everywhere = /^(?:for|in) (?:all|every) projects?[:,]?\s*/i
  const text = said.replace(everywhere, '')
  return {
    text: text.charAt(0).toUpperCase() + text.slice(1),
    everywhere: everywhere.test(said),
  }
}
