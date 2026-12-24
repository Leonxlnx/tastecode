import type { ParamsOf, ResultOf, Theme, ThemePicture } from '@harness/contracts'
import {
  builtInTheme,
  isBuiltInTheme,
  isPictureFile,
  namedFiles,
  readTheme,
  themeId,
} from '@harness/themes'
import type { DemoPush } from './demo-server.js'

type Kept = {
  theme: Theme
  programs: Record<string, string>
  pictures: Map<string, { kind: ThemePicture; data: string }>
}

/** Themes of the person's own, for the design sandbox: the same reader, kept in memory. */
export class DemoThemes {
  readonly #kept = new Map<string, Kept>()
  #saves = 0

  constructor(private readonly push: DemoPush) {}

  list(): ResultOf<'themes.list'> {
    const themes = [...this.#kept.values()]
      .map((one) => one.theme)
      .toSorted((a, b) => a.name.localeCompare(b.name))
    return { themes, folder: '/themes' }
  }

  save(asked: ParamsOf<'themes.save'>): ResultOf<'themes.save'> {
    const name = typeof asked.theme['name'] === 'string' ? asked.theme['name'] : 'theme'
    const id = asked.id ?? this.#unused(themeId(name))
    const before = this.#kept.get(id)
    if (before && !asked.replace) throw new Error(`There is a theme "${id}" already.`)
    const source = `${JSON.stringify(asked.theme, null, 2)}\n`
    const [program] = namedFiles(source).programs
    const programs = {
      ...before?.programs,
      ...asked.programs,
      ...(asked.program !== undefined && program ? { [program]: asked.program } : {}),
    }
    const pictures = new Map(before?.pictures)
    for (const { name: file, data } of asked.pictures ?? []) {
      if (!isPictureFile(file)) throw new Error(`The picture "${file}" cannot be used.`)
      const mimeType = file.endsWith('.webp') ? 'image/webp' : 'image/png'
      const kind = { name: file, mimeType, bytes: data.length, version: `${this.#saves}` } as const
      pictures.set(file, { kind, data })
    }
    return { theme: this.#keep(id, source, programs, pictures) }
  }

  duplicate({ id, name }: ParamsOf<'themes.duplicate'>): ResultOf<'themes.duplicate'> {
    const from = this.#kept.get(id)
    const theme = from?.theme ?? builtInTheme(id)
    if (!theme) throw new Error(`There is no theme "${id}".`)
    const source = `${JSON.stringify({ ...JSON.parse(theme.source), name }, null, 2)}\n`
    return {
      theme: this.#keep(
        this.#unused(themeId(name)),
        source,
        from?.programs ?? theme.programs,
        new Map(from?.pictures),
      ),
    }
  }

  delete({ id }: ParamsOf<'themes.delete'>): ResultOf<'themes.delete'> {
    if (this.#kept.delete(id)) this.push('themes.changed', { changed: [], removed: [id] })
    return {}
  }

  picture({ id, name }: ParamsOf<'themes.picture'>): ResultOf<'themes.picture'> {
    const found = this.#kept.get(id)?.pictures.get(name)
    if (!found) throw new Error('The theme has no such picture.')
    return { mimeType: found.kind.mimeType, data: found.data }
  }

  #keep(id: string, source: string, programs: Kept['programs'], pictures: Kept['pictures']) {
    this.#saves += 1
    const kinds = [...pictures.values()].map((one) => one.kind)
    const theme: Theme = {
      ...readTheme({ id, file: 'theme.json', source, programs, pictures: kinds }, `${this.#saves}`),
      path: `${id}/theme.json`,
    }
    this.#kept.set(id, { theme, programs, pictures })
    this.push('themes.changed', { changed: [theme], removed: [] })
    return theme
  }

  #unused(id: string): string {
    const taken = (one: string) => this.#kept.has(one) || isBuiltInTheme(one)
    if (!taken(id)) return id
    for (let count = 2; ; count += 1) if (!taken(`${id}-${count}`)) return `${id}-${count}`
  }
}
