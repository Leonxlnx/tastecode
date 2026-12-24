/**
 * The person's own themes: files in the `themes` folder of the app's data folder, `<id>.json` or
 * `<id>/theme.json` with its wallpaper program and pictures beside it (docs/THEMES.md). This reads
 * and checks them, keeps watching while anybody listens, and writes the ones the app or an agent
 * saves.
 *
 * A theme's files may come from anywhere, so nothing is followed out of the folder: links are not
 * read, names are plain names, sizes are bounded before a file is opened, and a picture is known
 * by its bytes, never by its ending.
 */
import { createHash, randomUUID } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import {
  THEME_LIMITS,
  type ParamsOf,
  type ResultOf,
  type Theme,
  type ThemePicture,
  type ThemeProblem,
} from '@harness/contracts'
import {
  builtInTheme,
  isBuiltInTheme,
  isPictureFile,
  isProgramFile,
  isThemeId,
  namedFiles,
  readTheme,
  themeId,
} from '@harness/themes'
import { staysOnThisComputer } from '@harness/proc/network-links'

/** A refusal the person (or the agent) should read. */
export class ThemeRefusedError extends Error {}

export type ThemesChange = { changed: Theme[]; removed: string[] }

/** Where a theme sits: its own folder, or one file. */
type Place = { entry: string; folder: boolean }
type Known = Place & { theme: Theme }

const THEME_FILE = 'theme.json'
const PROGRAM_FILE = 'wallpaper.glsl'
/** An editor's writes arrive in bursts; this waits for the last of one. */
const SETTLE_MS = 50
/** A file caught half written is read once more before it is called broken. */
const AGAIN_MS = 120
/** The most points a picture may have: decoding is what costs, not its bytes. */
const PICTURE_POINTS = 50_000_000

const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code
const pause = (ms: number) => new Promise<void>((resolve) => void setTimeout(resolve, ms))
const inside = (folder: string, file: string) => {
  const way = path.relative(folder, file)
  return way !== '' && !path.isAbsolute(way) && way.split(path.sep)[0] !== '..'
}

type PictureKind = { mimeType: ThemePicture['mimeType']; width: number; height: number }

/** The kind and size a picture's own first bytes say it has. */
export function pictureKind(bytes: Buffer): PictureKind | undefined {
  if (bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return { mimeType: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
  if (
    bytes.length >= 30 &&
    bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP'
  ) {
    const form = bytes.toString('latin1', 12, 16)
    if (form === 'VP8X')
      return {
        mimeType: 'image/webp',
        width: bytes.readUIntLE(24, 3) + 1,
        height: bytes.readUIntLE(27, 3) + 1,
      }
    if (form === 'VP8L') {
      const packed = bytes.readUInt32LE(21)
      return {
        mimeType: 'image/webp',
        width: (packed & 0x3fff) + 1,
        height: ((packed >>> 14) & 0x3fff) + 1,
      }
    }
    if (form === 'VP8 ')
      return {
        mimeType: 'image/webp',
        width: bytes.readUInt16LE(26) & 0x3fff,
        height: bytes.readUInt16LE(28) & 0x3fff,
      }
    return undefined
  }
  if (bytes.length >= 4 && bytes.readUInt16BE(0) === 0xffd8) {
    // A JPEG says its size in the first frame header (SOF), after any number of other parts.
    let at = 2
    while (at + 9 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1]!
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return {
          mimeType: 'image/jpeg',
          height: bytes.readUInt16BE(at + 5),
          width: bytes.readUInt16BE(at + 7),
        }
      at += marker === 0xff ? 1 : 2 + bytes.readUInt16BE(at + 2)
    }
  }
  return undefined
}

/** The programs of a save by the file each belongs in, of those its theme names. */
function programsOf(
  { program, programs = {} }: Pick<ParamsOf<'themes.save'>, 'program' | 'programs'>,
  named: readonly string[],
): Map<string, string> {
  const files = new Map(Object.entries(programs))
  for (const file of files.keys())
    if (!named.includes(file))
      throw new ThemeRefusedError(`The theme's file names no program "${file.slice(0, 100)}".`)
  if (program === undefined) return files
  const [only, ...more] = named.filter((file) => !files.has(file))
  if (only === undefined || more.length > 0)
    throw new ThemeRefusedError(
      `The theme names ${named.map((file) => `"${file}"`).join(' and ')}: say which of them the program is.`,
    )
  return files.set(only, program)
}

export class ThemeLibrary {
  readonly folder: string
  readonly #changed: (change: ThemesChange) => void
  readonly #listen: typeof watch
  readonly #known = new Map<string, Known>()
  #ready: Promise<void> | undefined
  #watcher: FSWatcher | undefined
  #closed = false
  /** One thing at a time: a save's own files are never read half written. */
  #turn: Promise<unknown> = Promise.resolve()
  /** What moved since the last look, by its name in the folder; '' is everything. */
  #moved = new Set<string>()
  #settle: NodeJS.Timeout | undefined

  constructor(options: {
    folder: string
    changed: (change: ThemesChange) => void
    /** How the folder is watched; a test takes it away. */
    watch?: typeof watch
  }) {
    this.folder = options.folder
    this.#changed = options.changed
    this.#listen = options.watch ?? watch
  }

  async list(): Promise<ResultOf<'themes.list'>> {
    await this.#fresh()
    return { themes: this.#sorted(), folder: this.folder }
  }

  async get(id: string): Promise<Theme | undefined> {
    await this.#fresh()
    return this.#known.get(id)?.theme
  }

  async save(asked: ParamsOf<'themes.save'>): Promise<Theme> {
    await this.#start()
    return this.#one(async () => {
      const name = typeof asked.theme['name'] === 'string' ? asked.theme['name'] : ''
      // An id that is asked for is that theme or a refusal; one made from a name finds its own place,
      // so a theme may be called what one of the app's is.
      if (asked.id) this.#free(asked.id)
      const taken = await this.#entries()
      const id = asked.id ?? this.#unused(themeId(name || 'theme'), taken)
      const before = this.#known.get(id)
      if (before && !asked.replace)
        throw new ThemeRefusedError(
          `There is a theme "${id}" already. Save it with replace, or under another id.`,
        )
      const place = asked.replace ? before : undefined
      if (!place && this.#known.size >= THEME_LIMITS.themes)
        throw new ThemeRefusedError(
          `There are ${THEME_LIMITS.themes} themes already; delete one first.`,
        )

      // Another theme may sit in a file this one would take: `a b.json` has the id `a-b` too.
      if (!place && (taken.has(id) || taken.has(`${id}.json`)))
        throw new ThemeRefusedError(
          `Something else called "${id}" is in the themes folder already; use another id.`,
        )

      const theme = { ...asked.theme }
      if (asked.program !== undefined) {
        // The program needs a name in the file; without one it gets the usual.
        const named = namedFiles(JSON.stringify(theme)).programs[0]
        if (!named) {
          const own = theme['wallpaper']
          theme['wallpaper'] = {
            ...(typeof own === 'object' && own !== null && !Array.isArray(own) ? own : {}),
            program: PROGRAM_FILE,
          }
        }
      }
      const source = `${JSON.stringify(theme, null, 2)}\n`
      if (Buffer.byteLength(source) > THEME_LIMITS.fileBytes)
        throw new ThemeRefusedError(
          `The theme's file is over ${THEME_LIMITS.fileBytes / 1024} KB, the most one may have.`,
        )
      const files: { name: string; data: string | Buffer }[] = []
      for (const [file, data] of programsOf(asked, namedFiles(source).programs)) {
        if (Buffer.byteLength(data) > THEME_LIMITS.programBytes)
          throw new ThemeRefusedError(
            `The program is over ${THEME_LIMITS.programBytes / 1024} KB, the most one may have.`,
          )
        files.push({ name: file, data })
      }
      for (const picture of asked.pictures ?? []) {
        const data = Buffer.from(picture.data, 'base64')
        const wrong = isPictureFile(picture.name)
          ? this.#pictureFault(data, data.length)
          : 'its name has to be a plain file name such as "city.webp"'
        if (wrong)
          throw new ThemeRefusedError(`The picture "${picture.name}" cannot be used: ${wrong}.`)
        files.push({ name: picture.name, data })
      }

      if (files.length === 0 && (!place || !place.folder)) {
        const entry = place?.entry ?? `${id}.json`
        await this.#write(path.join(this.folder, entry), source)
        return this.#took(id, { entry, folder: false })
      }
      if (place?.folder) {
        const folder = path.join(this.folder, place.entry)
        // The theme's file last: whoever reads meanwhile finds what it names.
        for (const { name: file, data } of files) await this.#write(path.join(folder, file), data)
        await this.#write(path.join(folder, THEME_FILE), source)
        return this.#took(id, place)
      }
      await this.#makeFolder(id, [...files, { name: THEME_FILE, data: source }])
      // One file until now: its folder takes its place.
      if (place) await rm(path.join(this.folder, place.entry), { force: true })
      return this.#took(id, { entry: id, folder: true })
    })
  }

  async duplicate({ id, name }: ParamsOf<'themes.duplicate'>): Promise<Theme> {
    await this.#start()
    const shipped = builtInTheme(id)
    if (shipped) {
      const [program] = Object.values(shipped.programs)
      return this.save({
        theme: { ...(JSON.parse(shipped.source) as Record<string, unknown>), name },
        ...(program === undefined ? {} : { program }),
      })
    }
    return this.#one(async () => {
      const own = this.#need(id)
      let raw: unknown
      try {
        raw = JSON.parse(own.theme.source)
      } catch {
        raw = undefined
      }
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
        throw new ThemeRefusedError('Its file cannot be read, so there is nothing to copy.')
      const next = this.#unused(themeId(name), await this.#entries())
      const source = `${JSON.stringify({ ...raw, name }, null, 2)}\n`
      if (!own.folder) {
        await this.#write(path.join(this.folder, `${next}.json`), source)
        return this.#took(next, { entry: `${next}.json`, folder: false })
      }
      const from = path.join(this.folder, own.entry)
      const beside = [
        ...Object.keys(own.theme.programs),
        ...own.theme.pictures.map((picture) => picture.name),
      ]
      await this.#makeFolder(next, [{ name: THEME_FILE, data: source }], beside, from)
      return this.#took(next, { entry: next, folder: true })
    })
  }

  async delete(id: string): Promise<void> {
    await this.#start()
    await this.#one(async () => {
      const own = this.#need(id)
      // `rm` takes a link itself, never what it points to; #read let none in to begin with.
      await rm(path.join(this.folder, own.entry), { recursive: true, force: true, maxRetries: 3 })
      this.#known.delete(id)
      this.#changed({ changed: [], removed: [id] })
    })
  }

  async picture({ id, name }: ParamsOf<'themes.picture'>): Promise<ResultOf<'themes.picture'>> {
    await this.#start()
    const own = this.#known.get(id)
    const listed = own?.theme.pictures.find((one) => one.name === name)
    const missing = new ThemeRefusedError('The theme has no such picture.')
    if (!own?.folder || !listed || !isPictureFile(name)) throw missing
    const folder = path.join(this.folder, own.entry)
    const data = await this.#bytes(folder, name, THEME_LIMITS.pictureBytes)
    if (typeof data === 'string') throw missing
    const kind = pictureKind(data)
    if (!kind || this.#pictureFault(data, data.length)) throw missing
    return { mimeType: kind.mimeType, data: data.toString('base64') }
  }

  close(): void {
    this.#closed = true
    clearTimeout(this.#settle)
    this.#watcher?.close()
    this.#watcher = undefined
  }

  // ── reading ──

  /** The folder made, read once and watched, on the first ask: an app nobody themes pays nothing. */
  #start(): Promise<void> {
    this.#ready ??= this.#one(async () => {
      await mkdir(this.folder, { recursive: true })
      this.#watch()
      await this.#readAll()
    }).catch((error: unknown) => {
      this.#ready = undefined
      throw error
    })
    return this.#ready
  }

  /** What is there now. Without a watcher nobody says what moved, so the folder is read again. */
  async #fresh(): Promise<void> {
    const first = this.#ready === undefined
    await this.#start()
    if (first || this.#watcher || this.#closed) return
    this.#watch()
    await this.#one(() => this.#look(new Set(['']))).catch(() => undefined)
  }

  #one<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#turn.then(run)
    this.#turn = next.catch(() => undefined)
    return next
  }

  #watch(): void {
    if (this.#closed || this.#watcher) return
    try {
      const watcher = this.#listen(
        this.folder,
        { recursive: true, persistent: false },
        (_kind, name) => {
          this.#stir(name ? (String(name).split(/[\\/]/)[0] ?? '') : '')
        },
      )
      watcher.on('error', () => {
        watcher.close()
        if (this.#watcher === watcher) this.#watcher = undefined
        // The folder went or the system lost count: look at everything again, and watch anew.
        const again = setTimeout(() => {
          if (this.#closed) return
          void mkdir(this.folder, { recursive: true }).then(
            () => {
              this.#watch()
              this.#stir('')
            },
            () => undefined,
          )
        }, 2_000)
        again.unref()
      })
      this.#watcher = watcher
    } catch {
      // Without a watcher a change shows at the next list (#fresh).
    }
  }

  #stir(entry: string): void {
    if (this.#closed) return
    this.#moved.add(entry)
    clearTimeout(this.#settle)
    this.#settle = setTimeout(() => {
      const moved = this.#moved
      this.#moved = new Set()
      void this.#one(() => this.#look(moved)).catch(() => undefined)
    }, SETTLE_MS)
  }

  /** Reads what moved again and says what really changed. */
  async #look(moved: ReadonlySet<string>): Promise<void> {
    if (this.#closed) return
    if (moved.has('')) {
      const before = new Map([...this.#known].map(([id, one]) => [id, one.theme.version]))
      await this.#readAll()
      const removed = [...before.keys()].filter((id) => !this.#known.has(id))
      const changed = this.#sorted().filter((theme) => before.get(theme.id) !== theme.version)
      if (changed.length > 0 || removed.length > 0) this.#changed({ changed, removed })
      return
    }
    const changed: Theme[] = []
    const removed: string[] = []
    for (const entry of moved) {
      const known = [...this.#known].find(([, one]) => one.entry === entry)
      const place = await this.#place(entry)
      if (!place) {
        if (!known) continue
        this.#known.delete(known[0])
        removed.push(known[0])
        continue
      }
      const id = known?.[0] ?? this.#idFor(entry)
      if (id === undefined) continue
      let theme = await this.#read(id, place)
      if (theme && Object.keys(theme.sides).length === 0) {
        await pause(AGAIN_MS)
        theme = (await this.#read(id, place)) ?? theme
      }
      if (!theme || theme.version === known?.[1].theme.version) continue
      this.#known.set(id, { ...place, theme })
      changed.push(theme)
    }
    if (!this.#closed && (changed.length > 0 || removed.length > 0))
      this.#changed({ changed, removed })
  }

  async #readAll(): Promise<void> {
    // Those called as their own id first: `a-b.json` keeps `a-b` whatever `a b.json` would like.
    const own = (entry: string) => (isThemeId(entry.replace(/\.json$/, '')) ? 0 : 1)
    const entries = (await readdir(this.folder)).toSorted(
      (a, b) => own(a) - own(b) || (a < b ? -1 : 1),
    )
    const before = new Map([...this.#known].map(([id, one]) => [one.entry, id]))
    this.#known.clear()
    for (const entry of entries) {
      if (this.#known.size >= THEME_LIMITS.themes) break
      const place = await this.#place(entry)
      if (!place) continue
      const id = before.get(entry) ?? this.#idFor(entry)
      if (id === undefined || this.#known.has(id)) continue
      const theme = await this.#read(id, place)
      if (theme) this.#known.set(id, { ...place, theme })
    }
  }

  /** What an entry of the folder is: a theme's file, a theme's folder, or nothing of ours. */
  async #place(entry: string): Promise<Place | undefined> {
    if (entry.startsWith('.')) return undefined
    const at = path.join(this.folder, entry)
    try {
      // `lstat`: a link is not followed, so it is neither a file nor a folder here. Behind one
      // that leads to another computer nothing is looked up.
      const [is, own] = await Promise.all([
        lstat(at),
        staysOnThisComputer(at, this.folder)
          .then((stays) => (stays ? lstat(path.join(at, THEME_FILE)) : undefined))
          .catch(() => undefined),
      ])
      if (is.isFile()) return /\.json$/i.test(entry) ? { entry, folder: false } : undefined
      return is.isDirectory() && own?.isFile() ? { entry, folder: true } : undefined
    } catch {
      return undefined
    }
  }

  /** The id of a file somebody put here, whatever they called it. */
  #idFor(entry: string): string | undefined {
    const bare = entry.replace(/\.json$/i, '')
    const id = isThemeId(bare) ? bare : themeId(bare)
    if (!isBuiltInTheme(id) && !this.#known.has(id)) return id
    return this.#unused(isBuiltInTheme(id) ? `my-${id}` : id)
  }

  async #read(id: string, place: Place): Promise<Theme | undefined> {
    const folder = place.folder ? path.join(this.folder, place.entry) : this.folder
    const file = place.folder ? THEME_FILE : place.entry
    const at = place.folder ? `${place.entry}/${THEME_FILE}` : place.entry
    const problems: ThemeProblem[] = []
    const wrong = (name: string, reason: string) =>
      void problems.push({ file: name.slice(0, 200), reason, kind: 'error' })
    const hash = createHash('sha256').update(id)
    const read = await this.#bytes(folder, file, THEME_LIMITS.fileBytes)
    if (read === 'ENOENT') return undefined
    if (typeof read === 'string') {
      wrong(file, read)
      const version = hash.update(read).digest('hex').slice(0, 16)
      return { ...readTheme({ id, file, source: undefined, problems }, version), path: at }
    }
    const source = read.toString('utf8').replace(/^\uFEFF/, '')
    hash.update(source)

    const programs: Record<string, string> = {}
    const pictures: ThemePicture[] = []
    if (place.folder) {
      const named = namedFiles(source)
      for (const name of named.programs) {
        const program = await this.#bytes(folder, name, THEME_LIMITS.programBytes)
        hash.update(name).update(typeof program === 'string' ? program : new Uint8Array(program))
        if (program === 'ENOENT') continue
        if (typeof program === 'string') wrong(name, program)
        else programs[name] = program.toString('utf8').replace(/^\uFEFF/, '')
      }
      for (const name of named.pictures) {
        const picture = await this.#bytes(folder, name, THEME_LIMITS.pictureBytes)
        hash.update(name).update(typeof picture === 'string' ? picture : new Uint8Array(picture))
        if (picture === 'ENOENT') continue
        const fault =
          typeof picture === 'string' ? picture : this.#pictureFault(picture, picture.length)
        const kind = typeof picture === 'string' ? undefined : pictureKind(picture)
        if (fault || !kind || typeof picture === 'string')
          wrong(name, fault ?? 'It is not a PNG, JPEG or WebP picture')
        else
          pictures.push({
            name,
            mimeType: kind.mimeType,
            bytes: picture.length,
            version: createHash('sha256')
              .update(new Uint8Array(picture))
              .digest('hex')
              .slice(0, 16),
          })
      }
    }
    const version = hash.digest('hex').slice(0, 16)
    try {
      return {
        ...readTheme({ id, file, source, programs, pictures, problems }, version),
        path: at,
      }
    } catch {
      // One that cannot be checked is a theme with a problem, never the end of the whole list.
      wrong(file, 'It could not be checked.')
      return { ...readTheme({ id, file, source: undefined, problems }, version), path: at }
    }
  }

  #pictureFault(data: Buffer, bytes: number): string | undefined {
    if (bytes > THEME_LIMITS.pictureBytes)
      return `it is over ${THEME_LIMITS.pictureBytes / 1024 / 1024} MB`
    const kind = pictureKind(data)
    if (!kind) return 'it is not a PNG, JPEG or WebP picture'
    if (kind.width < 1 || kind.height < 1 || kind.width * kind.height > PICTURE_POINTS)
      return `it has more than ${PICTURE_POINTS / 1_000_000} million points`
    return undefined
  }

  /**
   * A file of a theme, whole and no larger than it may be, or why not: `ENOENT`, or a sentence.
   * Only a plain file that really sits in that folder is opened. What can be asked together is:
   * on a busy computer every wait of its own shows between a save and the changed page.
   */
  async #bytes(folder: string, name: string, most: number): Promise<Buffer | string> {
    const file = path.join(folder, name)
    try {
      const [is, root, home, real] = await Promise.all([
        lstat(file),
        realpath(this.folder),
        realpath(folder),
        staysOnThisComputer(file, this.folder)
          .then((stays) => (stays ? realpath(file) : undefined))
          .catch(() => undefined),
      ])
      if (!is.isFile()) return 'It is a link or a folder; only a file of the theme itself is read.'
      if (real === undefined) return 'ENOENT'
      if ((folder !== this.folder && !inside(root, home)) || !inside(home, real))
        return 'It leads out of the theme’s own folder.'
      const handle = await open(file, 'r')
      try {
        const { size } = await handle.stat()
        if (size > most)
          return `It is over ${most >= 1024 * 1024 ? `${most / 1024 / 1024} MB` : `${most / 1024} KB`}, the most it may have.`
        const whole = Buffer.alloc(size + 1)
        let filled = 0
        for (;;) {
          const { bytesRead } = await handle.read(whole, filled, whole.length - filled, null)
          filled += bytesRead
          if (bytesRead === 0 || filled >= size) break
        }
        // It grew while it was read: whoever writes it is not done, and its change is on its way.
        if (filled > size) return 'It cannot be read right now.'
        return Buffer.from(whole.subarray(0, filled))
      } finally {
        await handle.close()
      }
    } catch (error) {
      return code(error) === 'ENOENT' || code(error) === 'ENOTDIR'
        ? 'ENOENT'
        : 'It cannot be read right now.'
    }
  }

  // ── writing ──

  /** Beside its place first, then moved there: nobody ever reads half a file. */
  async #write(file: string, data: string | Buffer): Promise<void> {
    const draft = path.join(path.dirname(file), `.${randomUUID()}.tmp`)
    try {
      await writeFile(draft, data, { flag: 'wx' })
      await rename(draft, file)
    } catch (error) {
      await rm(draft, { force: true }).catch(() => undefined)
      throw new ThemeRefusedError(`The theme could not be written (${code(error) ?? 'unknown'}).`)
    }
  }

  async #makeFolder(
    id: string,
    files: readonly { name: string; data: string | Buffer }[],
    copies: readonly string[] = [],
    from = '',
  ): Promise<void> {
    const draft = path.join(this.folder, `.${randomUUID()}.tmp`)
    try {
      await mkdir(draft)
      for (const { name, data } of files) await writeFile(path.join(draft, name), data)
      for (const name of copies)
        if (isPictureFile(name) || isProgramFile(name))
          await copyFile(path.join(from, name), path.join(draft, name))
      await rename(draft, path.join(this.folder, id))
    } catch (error) {
      await rm(draft, { recursive: true, force: true }).catch(() => undefined)
      throw new ThemeRefusedError(`The theme could not be written (${code(error) ?? 'unknown'}).`)
    }
  }

  /** Reads what was just written as anybody would find it, and tells every window. */
  async #took(id: string, place: Place): Promise<Theme> {
    const theme = await this.#read(id, place)
    if (!theme) throw new ThemeRefusedError('The theme could not be read back.')
    const before = this.#known.get(id)?.theme.version
    this.#known.set(id, { ...place, theme })
    if (theme.version !== before) this.#changed({ changed: [theme], removed: [] })
    return theme
  }

  #need(id: string): Known {
    this.#free(id)
    const own = this.#known.get(id)
    if (!own) throw new ThemeRefusedError(`There is no theme "${id}".`)
    return own
  }

  #free(id: string): void {
    const shipped = builtInTheme(id)
    if (shipped)
      throw new ThemeRefusedError(
        `${shipped.name} comes with the app and stays as it is. Make a copy of it instead.`,
      )
    if (!isThemeId(id)) throw new ThemeRefusedError(`"${id}" cannot be a theme's id.`)
  }

  /** What lies in the folder by name, as systems compare names that keep no two apart by case. */
  async #entries(): Promise<ReadonlySet<string>> {
    const entries = await readdir(this.folder).catch((): string[] => [])
    return new Set(entries.map((entry) => entry.toLowerCase()))
  }

  /** `id`, or the next like it that no theme has and, of `taken`, no file either. */
  #unused(id: string, taken: ReadonlySet<string> = new Set()): string {
    const free = (one: string) =>
      !this.#known.has(one) && !isBuiltInTheme(one) && !taken.has(one) && !taken.has(`${one}.json`)
    if (free(id)) return id
    for (let count = 2; ; count += 1) {
      const next = `${id.slice(0, 40 - `-${count}`.length).replace(/-$/, '')}-${count}`
      if (free(next)) return next
    }
  }

  #sorted(): Theme[] {
    return [...this.#known.values()]
      .map((one) => one.theme)
      .toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1))
  }
}
