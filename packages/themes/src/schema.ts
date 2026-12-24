/**
 * What a theme's file holds, read by a forgiving hand: every right value is taken, every wrong one
 * is left out and named with its file, its key and the reason, so half a theme is still a theme
 * and its writer knows exactly what to put right. docs/THEMES.md says what may be in it.
 */
import {
  THEME_LIMITS,
  THEME_LOOKS,
  ThemeIdSchema,
  type Theme,
  type ThemeLook,
  type ThemePicture,
  type ThemeProblem,
  type ThemeSide,
  type ThemeSlider,
  type ThemeWallpaper,
} from '@harness/contracts'
import { hex, parseColour, toLch } from './color.js'
import { deriveTheme } from './derive.js'
import { checkProgram, isSliderName } from './glsl.js'
import { COLOUR_NAMES, isColourName } from './names.js'
import { SYNTAX_SEEDS } from './syntax.js'

export type ThemeFiles = {
  id: string
  /** The theme's file, as problems name it: `theme.json` or `<id>.json`. */
  file: string
  /** Its text; absent when it could not be read at all (`problems` says why). */
  source: string | undefined
  /** The programs beside it that were read, by file name. */
  programs?: Readonly<Record<string, string>>
  /** The pictures beside it. */
  pictures?: readonly ThemePicture[]
  /** What was already found wrong with the files themselves. */
  problems?: readonly ThemeProblem[]
}

/** Windows keeps these names for devices, whatever ending they carry. */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i
const FILE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,98}$/

/** A file name that stays in the theme's own folder on every system. */
const isPlainFile = (name: string) =>
  FILE.test(name) && !name.includes('..') && !/[ .]$/.test(name) && !DEVICE.test(name)
export const isProgramFile = (name: string) => isPlainFile(name) && /\.(?:glsl|frag)$/i.test(name)
export const isPictureFile = (name: string) =>
  isPlainFile(name) && /\.(?:png|jpe?g|webp)$/i.test(name)

/** Whether a theme may be called so: its name is a file's name on every system. */
export const isThemeId = (id: string) => ThemeIdSchema.safeParse(id).success && !DEVICE.test(id)

/** A theme's id from its name: "Tokyo, rainy night" is `tokyo-rainy-night`. */
export function themeId(name: string): string {
  const slug = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '')
  return isThemeId(slug) ? slug : `theme${slug ? `-${slug}` : ''}`.slice(0, 40).replace(/-$/, '')
}

type Row = Record<string, unknown>
const isRow = (value: unknown): value is Row =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const TOP = [
  'name',
  'look',
  'base',
  'text',
  'accent',
  'colors',
  'fonts',
  'corners',
  'grain',
  'wallpaper',
  'dark',
  'light',
] as const
const BLOCK = ['base', 'text', 'accent', 'colors', 'wallpaper'] as const
const WALLPAPER = ['program', 'picture', 'color', 'still', 'shade', 'leads', 'sliders'] as const

/** More problems than this are not told, and not looked for. */
const PROBLEMS = 100
/** A slider's limits: any number a person would write, and none a screen or a file cannot hold. */
const SLIDER = { most: 1_000_000, range: 0.000_1, steps: 100_000 } as const

/**
 * The nearest known word, for a name with a letter wrong. Comparing costs both lengths multiplied,
 * so a name longer than any known one is not compared.
 */
function nearest(word: string, known: readonly string[]): string | undefined {
  if (word.length > 40) return undefined
  const distance = (a: string, b: string) => {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i)
    for (let i = 1; i <= a.length; i += 1) {
      const next = [i]
      for (let k = 1; k <= b.length; k += 1)
        next.push(
          Math.min(row[k]! + 1, next[k - 1]! + 1, row[k - 1]! + (a[i - 1] === b[k - 1] ? 0 : 1)),
        )
      row = next
    }
    return row[b.length]!
  }
  const best = known
    .map((one) => ({ one, far: distance(word.toLowerCase(), one) }))
    .toSorted((a, b) => a.far - b.far)[0]
  return best && best.far <= Math.max(word.length > 3 ? 2 : 1, Math.floor(word.length / 4))
    ? best.one
    : undefined
}

const said = (value: unknown) => {
  // A list in a list in a list, thousands deep, is more than the writer of JSON can follow.
  if (typeof value === 'object' && value !== null)
    return Array.isArray(value) ? 'A list' : 'An object'
  const text = JSON.stringify(value) ?? String(value)
  return text.length > 60 ? `${text.slice(0, 57)}...` : text
}

export type NamedFiles = { programs: string[]; pictures: string[] }

/** The files beside a theme its text names, so nothing else in the folder is read. */
export function namedFiles(source: string): NamedFiles {
  const programs = new Set<string>()
  const pictures = new Set<string>()
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch {
    return { programs: [], pictures: [] }
  }
  if (!isRow(raw)) return { programs: [], pictures: [] }
  for (const holder of [raw, raw['dark'], raw['light']]) {
    const wallpaper = isRow(holder) ? holder['wallpaper'] : undefined
    if (!isRow(wallpaper)) continue
    const { program, picture } = wallpaper
    if (typeof program === 'string' && isProgramFile(program)) programs.add(program)
    if (typeof picture === 'string' && isPictureFile(picture)) pictures.add(picture)
  }
  return { programs: [...programs], pictures: [...pictures].slice(0, THEME_LIMITS.pictures) }
}

/** Reads and checks a theme. Never throws; `version` is the caller's, who knows the files. */
export function readTheme(files: ThemeFiles, version: string): Theme {
  const { id, file, source } = files
  const problems: ThemeProblem[] = [...(files.problems ?? [])]
  const wrong = (key: string | undefined, reason: string, from = file) =>
    void (
      problems.length < PROBLEMS &&
      problems.push({
        file: from,
        ...(key ? { key: key.slice(0, 160) } : {}),
        reason,
        kind: 'error',
      })
    )
  const theme: Theme = {
    id,
    name: id,
    version,
    sides: {},
    fonts: {},
    programs: {},
    pictures: [],
    problems: [],
    source: source ?? '',
  }
  const done = () => {
    // A wallpaper both looks use would say its faults twice.
    const key = (one: ThemeProblem) => JSON.stringify([one.file, one.key, one.reason])
    theme.problems = [...new Map(problems.map((one) => [key(one), one])).values()]
      .slice(0, PROBLEMS)
      .map((one) => ({ ...one, reason: one.reason.slice(0, 600) }))
    return theme
  }

  if (source === undefined) return done()
  let raw: unknown
  try {
    raw = JSON.parse(source)
  } catch (error) {
    // Somebody may be in the middle of writing it: it keeps its name meanwhile.
    theme.name = /"name"\s*:\s*"([^"\\\n]{1,60})"/.exec(source)?.[1]?.trim() || id
    wrong(undefined, `It is not valid JSON: ${(error as Error).message}`)
    return done()
  }
  if (!isRow(raw)) {
    wrong(undefined, 'It has to be one object: { "name": ..., "base": ... }.')
    return done()
  }
  const top = raw

  const unknown = (row: Row, known: readonly string[], prefix: string) => {
    for (const key of Object.keys(row)) {
      if (problems.length >= PROBLEMS) return
      if (known.includes(key) || key === '$schema') continue
      const meant = key === 'colours' ? 'colors' : nearest(key, known)
      wrong(
        prefix + key,
        meant ? `Unknown; did you mean "${meant}"?` : `Unknown. Known here: ${known.join(', ')}.`,
      )
    }
  }
  unknown(top, TOP, '')

  if (typeof top['name'] === 'string' && top['name'].trim()) {
    theme.name = top['name'].trim().slice(0, 60)
    if (top['name'].trim().length > 60) wrong('name', 'Longer than 60 letters; it was cut.')
  } else if (top['name'] !== undefined) wrong('name', 'It has to be a text.')

  // ── which looks ──
  const blocks: Partial<Record<ThemeLook, Row>> = {}
  for (const look of THEME_LOOKS) {
    const block = top[look]
    if (block === undefined) continue
    if (isRow(block)) {
      blocks[look] = block
      unknown(block, BLOCK, `${look}.`)
    } else wrong(look, 'It has to be an object with base, text and accent.')
  }
  let looks: ThemeLook[]
  const asked = top['look']
  if (asked === 'both') looks = [...THEME_LOOKS]
  else if (asked === 'dark' || asked === 'light') looks = [asked]
  else {
    if (asked !== undefined) wrong('look', `${said(asked)} is not "dark", "light" or "both".`)
    const base = parseColour(top['base'])
    looks = THEME_LOOKS.filter((look) => blocks[look])
    if (looks.length === 0) looks = [base && toLch(base).l > 0.6 ? 'light' : 'dark']
  }
  if (asked === 'both')
    for (const look of THEME_LOOKS) {
      if (blocks[look]) continue
      wrong(look, `look is "both", so it needs a "${look}" block with its own base and text.`)
      looks = looks.filter((one) => one !== look)
    }

  // ── fonts, corners and grain ──
  const fonts = top['fonts']
  if (isRow(fonts)) {
    unknown(fonts, ['interface', 'code'], 'fonts.')
    for (const kind of ['interface', 'code'] as const) {
      const name = fonts[kind]
      if (name === undefined) continue
      if (typeof name !== 'string') wrong(`fonts.${kind}`, 'It has to be the name of a font.')
      else if (!/^[\p{L}\p{N}][\p{L}\p{N} ._+&-]{0,63}$/u.test(name.trim()))
        wrong(`fonts.${kind}`, 'One font by its name, such as "Inter": letters, digits and spaces.')
      else theme.fonts[kind] = name.trim()
    }
  } else if (fonts !== undefined)
    wrong('fonts', 'It has to be an object: { "interface": "Inter", "code": "Cascadia Code" }.')
  const corners = top['corners']
  if (typeof corners === 'number' && corners >= 0 && corners <= 2) theme.corners = corners
  else if (corners !== undefined)
    wrong('corners', `${said(corners)} is not a number from 0 (square) to 2 (twice as round).`)
  const grain = top['grain']
  if (typeof grain === 'number' && grain >= 0.5 && grain <= 3) theme.grain = grain
  else if (grain !== undefined)
    wrong('grain', `${said(grain)} is not a number from 0.5 (fine) to 3 (large cells).`)

  // ── a look ──
  const pictures = new Map((files.pictures ?? []).map((one) => [one.name, one]))
  const checkedPrograms = new Map<string, boolean>()

  const number = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value)

  const sliders = (value: unknown, key: string): ThemeSlider[] => {
    if (value === undefined) return []
    if (!isRow(value)) {
      wrong(key, 'It has to be an object: { "rain": { "min": 0, "max": 1, "value": 0.5 } }.')
      return []
    }
    const out: ThemeSlider[] = []
    for (const [name, row] of Object.entries(value)) {
      const at = `${key}.${name}`
      if (out.length === THEME_LIMITS.sliders) {
        wrong(at, `A wallpaper has ${THEME_LIMITS.sliders} sliders at most.`)
        break
      }
      if (!isSliderName(name)) {
        wrong(
          at,
          'The name cannot be used in a program: small letter first, then letters and digits.',
        )
        continue
      }
      if (!isRow(row) || !number(row['min']) || !number(row['max']) || row['min'] >= row['max']) {
        wrong(at, 'It needs numbers "min" and "max", min below max.')
        continue
      }
      const range = row['max'] - row['min']
      if (Math.max(-row['min'], row['max']) > SLIDER.most || range < SLIDER.range) {
        wrong(
          at,
          `"min" and "max" have to lie between -${SLIDER.most} and ${SLIDER.most}, at least ${SLIDER.range} apart.`,
        )
        continue
      }
      unknown(row, ['label', 'min', 'max', 'step', 'value'], `${at}.`)
      const { min, max } = row as { min: number; max: number }
      let start = (min + max) / 2
      if (number(row['value'])) {
        start = Math.min(max, Math.max(min, row['value']))
        if (start !== row['value']) wrong(`${at}.value`, `It is not between ${min} and ${max}.`)
      } else if (row['value'] !== undefined) wrong(`${at}.value`, 'It has to be a number.')
      const step = row['step']
      const steps = number(step) && step <= range && step >= range / SLIDER.steps
      if (step !== undefined && !steps)
        wrong(`${at}.step`, 'It has to be a number above 0, and no larger than the slider is long.')
      const label = typeof row['label'] === 'string' ? row['label'].trim().slice(0, 40) : ''
      out.push({
        name,
        label: label || name.charAt(0).toUpperCase() + name.slice(1),
        min,
        max,
        step: number(step) && steps ? step : range / 100,
        value: start,
      })
    }
    return out
  }

  const picture = (value: unknown, key: string): string | undefined => {
    if (value === undefined) return undefined
    if (typeof value !== 'string' || !isPictureFile(value)) {
      wrong(key, 'The name of a PNG, JPEG or WebP beside theme.json, such as "city.webp".')
      return undefined
    }
    if (!pictures.has(value)) {
      if (!problems.some((one) => one.file === value))
        wrong(key, `There is no picture "${value}" in the theme's folder.`)
      return undefined
    }
    if (!theme.pictures.some((one) => one.name === value)) theme.pictures.push(pictures.get(value)!)
    return value
  }

  const wallpaper = (value: unknown, key: string, base: string): ThemeWallpaper | undefined => {
    if (value === undefined) return undefined
    if (!isRow(value)) {
      wrong(key, 'It has to be an object with a "program", a "picture" or a "color".')
      return undefined
    }
    unknown(value, WALLPAPER, `${key}.`)
    const colour = (name: 'still' | 'color') => {
      if (value[name] === undefined) return undefined
      const parsed = parseColour(value[name])
      if (!parsed)
        wrong(`${key}.${name}`, `${said(value[name])} is not a colour, such as "#10141f".`)
      return parsed && hex({ ...parsed, a: 1 })
    }
    const still = colour('still') ?? colour('color') ?? base
    let shade = 40
    if (number(value['shade']) && value['shade'] >= 0 && value['shade'] <= 100)
      shade = value['shade']
    else if (value['shade'] !== undefined)
      wrong(`${key}.shade`, 'It has to be a number from 0 to 100.')
    const { leads } = value
    if (leads !== undefined && typeof leads !== 'boolean')
      wrong(`${key}.leads`, 'It has to be true or false.')
    // Only what the writer asked for is kept: a wallpaper leads by itself.
    const place = leads === false ? { leads } : {}
    const own = picture(value['picture'], `${key}.picture`)

    if (value['program'] !== undefined) {
      const name = value['program']
      const listed = sliders(value['sliders'], `${key}.sliders`)
      const text =
        typeof name === 'string' && files.programs && Object.hasOwn(files.programs, name)
          ? files.programs[name]
          : undefined
      if (typeof name !== 'string' || !isProgramFile(name))
        wrong(`${key}.program`, 'The name of a .glsl file beside theme.json, such as "rain.glsl".')
      else if (text === undefined) {
        if (!problems.some((one) => one.file === name))
          wrong(`${key}.program`, `There is no program "${name}" in the theme's folder.`)
      } else {
        let fine = checkedPrograms.get(name)
        if (fine === undefined) {
          const faults = checkProgram(text)
          for (const { line, reason } of faults)
            wrong(line === undefined ? undefined : `line ${line}`, reason, name)
          fine = faults.length === 0
          checkedPrograms.set(name, fine)
        }
        if (fine) {
          theme.programs[name] = text
          return {
            kind: 'program',
            program: name,
            ...(own ? { picture: own } : {}),
            still,
            shade,
            ...place,
            sliders: listed,
          }
        }
      }
    } else if (value['sliders'] !== undefined)
      wrong(`${key}.sliders`, 'Sliders belong to a program, and this wallpaper has none.')
    if (own) return { kind: 'picture', picture: own, still, shade, ...place }
    if (['program', 'picture', 'color', 'still'].every((name) => value[name] === undefined))
      wrong(key, 'It needs a "program", a "picture" or a "color".')
    return { kind: 'colour', still }
  }

  for (const look of looks) {
    const block = blocks[look] ?? {}
    const where = (key: string) => (block[key] === undefined ? key : `${look}.${key}`)
    const value = (key: string) => block[key] ?? top[key]
    const seed = (key: 'base' | 'text' | 'accent') => {
      const given = value(key)
      const parsed = parseColour(given)
      if (parsed) return hex({ ...parsed, a: 1 })
      // Without an accent, the text's own colour is the emphasis: the app's own way.
      if (given === undefined && key === 'accent')
        return parseColour(value('text'))
          ? hex(parseColour(value('text'))!)
          : SYNTAX_SEEDS[look].accent
      wrong(
        blocks[look] ? `${look}.${key}` : key,
        given === undefined
          ? 'It is missing; the app’s own colour is used.'
          : `${said(given)} is not a colour, such as "#1a1b26" or "oklch(0.2 0.03 270)".`,
      )
      return SYNTAX_SEEDS[look][key]
    }
    const side: ThemeSide = {
      base: seed('base'),
      text: seed('text'),
      accent: seed('accent'),
      colours: {},
    }
    // Where a colour was set, so a correction names the right place.
    const place = new Map<string, string>()
    for (const [holder, prefix] of [
      [top, 'colors.'],
      [block, `${look}.colors.`],
    ] as const) {
      const colours = holder['colors'] ?? holder['colours']
      if (colours === undefined) continue
      if (!isRow(colours)) {
        if (holder !== top || look === looks[0])
          wrong(prefix.slice(0, -1), 'It has to be an object: { "card": "#1f2335" }.')
        continue
      }
      for (const [name, given] of Object.entries(colours)) {
        // What stands at the top is said once, not again for the second look.
        const quiet = holder === top && look !== looks[0]
        const parsed = parseColour(given)
        if (!isColourName(name)) {
          const meant =
            quiet || problems.length >= PROBLEMS ? undefined : nearest(name, COLOUR_NAMES)
          if (!quiet)
            wrong(
              prefix + name,
              meant ? `No such colour; did you mean "${meant}"?` : 'No such colour.',
            )
        } else if (!parsed) {
          if (!quiet) wrong(prefix + name, `${said(given)} is not a colour, such as "#1f2335".`)
        } else {
          side.colours[name] = hex(parsed)
          place.set(name, prefix + name)
        }
      }
    }
    const { corrections } = deriveTheme(look, side)
    for (const { key, from, to, reason } of corrections)
      problems.push({
        file,
        key: place.get(key) ?? where(key),
        reason: `${from} became ${to}. ${reason}`,
        kind: 'corrected',
      })
    const paper = wallpaper(value('wallpaper'), where('wallpaper'), side.base)
    if (paper) side.wallpaper = paper
    theme.sides[look] = side
  }
  return done()
}
