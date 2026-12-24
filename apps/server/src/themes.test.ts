import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { THEME_LIMITS, ThemeSchema, type Theme } from '@harness/contracts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pictureKind, ThemeLibrary, type ThemesChange } from './themes.js'

let data: string
let folder: string
let library: ThemeLibrary
let told: ThemesChange[]

beforeEach(() => {
  data = realpathSync(mkdtempSync(path.join(tmpdir(), 'harness-themes-')))
  folder = path.join(data, 'themes')
  told = []
  library = new ThemeLibrary({ folder, changed: (change) => told.push(change) })
})
afterEach(() => {
  library.close()
  rmSync(data, { recursive: true, force: true, maxRetries: 5 })
})

const TOKYO = { name: 'Tokyo', look: 'dark', base: '#1a1b26', text: '#c0caf5', accent: '#7aa2f7' }
const PAINT = 'vec3 paint(vec2 uv, vec2 px, float t) { return base; }'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const put = (name: string, value: unknown) => {
  const file = path.join(folder, name)
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(
    file,
    typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value),
  )
}
async function until<T>(look: () => T | undefined, within = 15_000): Promise<T> {
  const end = Date.now() + within
  for (;;) {
    const found = look()
    if (found !== undefined) return found
    if (Date.now() > end) throw new Error('it did not happen in time')
    await wait(10)
  }
}
const heard = (is: (theme: Theme) => boolean) =>
  until(() => told.flatMap((one) => one.changed).find(is))
const ids = async () => (await library.list()).themes.map((theme) => theme.id)

describe('the themes folder', () => {
  it('is made on the first ask and is empty', async () => {
    expect(existsSync(folder)).toBe(false)
    expect(await library.list()).toEqual({ themes: [], folder })
    expect(existsSync(folder)).toBe(true)
  })

  it('holds single files and folders, whatever a person called them', async () => {
    put('tokyo.json', TOKYO)
    put('rain/theme.json', { ...TOKYO, name: 'Rain', wallpaper: { program: 'rain.glsl' } })
    put('rain/rain.glsl', PAINT)
    put('My Theme.json', { ...TOKYO, name: 'Mine' })
    put('syntax.json', { ...TOKYO, name: 'Not the app’s' })
    put('notes.txt', 'nothing')
    put('empty/readme.md', 'nothing')
    const { themes } = await library.list()
    expect(themes.map((theme) => theme.id).toSorted()).toEqual([
      'my-syntax',
      'my-theme',
      'rain',
      'tokyo',
    ])
    for (const theme of themes) {
      expect(ThemeSchema.parse(theme)).toEqual(theme)
      expect(theme.problems, theme.id).toEqual([])
    }
    expect(themes.find((theme) => theme.id === 'rain')?.programs).toEqual({ 'rain.glsl': PAINT })
  })

  it('names a broken file and goes on', async () => {
    put('broken.json', '{ "name": ')
    put('big.json', JSON.stringify({ ...TOKYO, more: 'x'.repeat(THEME_LIMITS.fileBytes) }))
    put('good.json', TOKYO)
    const { themes } = await library.list()
    const one = (id: string) => themes.find((theme) => theme.id === id)!
    expect(one('broken').sides).toEqual({})
    expect(one('broken').problems[0]).toMatchObject({ file: 'broken.json', kind: 'error' })
    expect(one('big').sides).toEqual({})
    expect(one('big').problems).toHaveLength(1)
    expect(one('big').problems[0]?.reason).toContain('64 KB')
    expect(one('good').problems).toEqual([])
  })
})

it('lists the others when one theme is made to break the check', async () => {
  put('good.json', TOKYO)
  put('deep/theme.json', { ...TOKYO, wallpaper: { program: 'deep.glsl' } })
  put('deep/deep.glsl', `vec3 paint(vec2 uv, vec2 px, float t) {${'{'.repeat(32_000)}`)
  const { themes } = await library.list()
  expect(themes.map((theme) => theme.id)).toEqual(['deep', 'good'])
  expect(themes[0]?.problems[0]?.file).toBe('deep.glsl')
  expect((await library.save({ theme: { ...TOKYO, name: 'New' } })).id).toBe('new')
})

it('reads the folder again at every list when nothing can watch it', async () => {
  const blind = new ThemeLibrary({
    folder,
    changed: (change) => told.push(change),
    watch: () => {
      throw new Error('no watches left')
    },
  })
  put('tokyo.json', TOKYO)
  expect((await blind.list()).themes.map((theme) => theme.name)).toEqual(['Tokyo'])
  put('tokyo.json', { ...TOKYO, name: 'Kyoto' })
  put('new.json', { ...TOKYO, name: 'New' })
  expect((await blind.list()).themes.map((theme) => theme.name)).toEqual(['Kyoto', 'New'])
  expect(told.at(-1)?.changed).toHaveLength(2)
  blind.close()
})

describe('an edit in any editor', () => {
  it('is told soon, once, and only when something changed', async () => {
    put('tokyo.json', TOKYO)
    await library.list()
    // The system may still be telling of the file made before the watch began.
    await wait(300)
    told.length = 0
    const waits = vi.spyOn(globalThis, 'setTimeout')
    put('tokyo.json', { ...TOKYO, accent: '#ff0066' })
    const theme = await heard((one) => one.sides.dark?.accent === '#ff0066')
    expect(theme.id).toBe('tokyo')
    // What the library waits by itself. A clock would measure how busy the computer is.
    const asked = waits.mock.calls.map(([, ms]) => ms ?? 0)
    waits.mockRestore()
    expect(asked.length).toBeGreaterThan(0)
    expect(Math.max(...asked)).toBeLessThanOrEqual(100)
    const count = told.length
    put('tokyo.json', { ...TOKYO, accent: '#ff0066' })
    await wait(400)
    expect(told).toHaveLength(count)
  })

  it('is told for a program, a new theme, one written by renaming, and one that is gone', async () => {
    put('rain/theme.json', { ...TOKYO, wallpaper: { program: 'rain.glsl' } })
    put('rain/rain.glsl', PAINT)
    await library.list()
    put('rain/rain.glsl', PAINT.replace('base', 'accent'))
    await heard((one) => one.programs['rain.glsl']?.includes('accent') ?? false)
    put('new.json', { ...TOKYO, name: 'New' })
    await heard((one) => one.name === 'New')
    put('.draft', JSON.stringify({ ...TOKYO, name: 'Renamed' }))
    renameSync(path.join(folder, '.draft'), path.join(folder, 'new.json'))
    await heard((one) => one.name === 'Renamed')
    rmSync(path.join(folder, 'new.json'))
    await until(() => told.find((one) => one.removed.includes('new')))
    rmSync(path.join(folder, 'rain'), { recursive: true })
    await until(() => told.find((one) => one.removed.includes('rain')))
    expect(await ids()).toEqual([])
  })

  it('is not called broken while it is half written', async () => {
    put('tokyo.json', TOKYO)
    await library.list()
    await wait(300)
    told.length = 0
    put('tokyo.json', '{ "name": "To')
    setTimeout(() => put('tokyo.json', { ...TOKYO, name: 'Whole' }), 70)
    await heard((one) => one.name === 'Whole')
    expect(told.flatMap((one) => one.changed).filter((one) => one.problems.length > 0)).toEqual([])
  })
})

describe('nothing leads out of the folder', () => {
  const link = (target: string, at: string) => symlinkSync(target, at, 'junction')

  it('reads no theme through a link', async () => {
    const outside = path.join(data, 'outside')
    mkdirSync(outside)
    writeFileSync(path.join(outside, 'theme.json'), JSON.stringify(TOKYO))
    mkdirSync(folder)
    link(outside, path.join(folder, 'linked'))
    expect(await ids()).toEqual([])
  })

  it('serves a picture only by its plain name, from its own folder', async () => {
    writeFileSync(path.join(data, 'secret.png'), PNG)
    put('city/theme.json', { ...TOKYO, wallpaper: { picture: 'city.png' } })
    put('city/city.png', PNG)
    put('city/other.png', PNG)
    put('up/theme.json', { ...TOKYO, wallpaper: { picture: '../../secret.png' } })
    const { themes } = await library.list()
    expect(themes.find((theme) => theme.id === 'city')?.pictures).toEqual([
      {
        name: 'city.png',
        mimeType: 'image/png',
        bytes: PNG.length,
        version: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    ])
    expect(themes.find((theme) => theme.id === 'up')?.pictures).toEqual([])
    expect(await library.picture({ id: 'city', name: 'city.png' })).toEqual({
      mimeType: 'image/png',
      data: PNG.toString('base64'),
    })
    for (const name of [
      '../../secret.png',
      '..\\..\\secret.png',
      'other.png',
      'theme.json',
      'none.png',
    ])
      await expect(library.picture({ id: 'city', name }), name).rejects.toThrow('no such picture')
    await expect(library.picture({ id: 'up', name: 'secret.png' })).rejects.toThrow()
  })

  it('knows a picture by its bytes and bounds its size', async () => {
    put('page/theme.json', { ...TOKYO, wallpaper: { picture: 'page.png' } })
    put('page/page.png', '<html><script>alert(1)</script></html>')
    const huge = Buffer.from(PNG)
    huge.writeUInt32BE(60_000, 16)
    huge.writeUInt32BE(60_000, 20)
    put('huge/theme.json', { ...TOKYO, wallpaper: { picture: 'huge.png' } })
    put('huge/huge.png', huge)
    const { themes } = await library.list()
    for (const theme of themes) {
      expect(theme.pictures).toEqual([])
      expect(theme.problems).toHaveLength(1)
    }
    await expect(library.picture({ id: 'page', name: 'page.png' })).rejects.toThrow()
    await expect(library.picture({ id: 'huge', name: 'huge.png' })).rejects.toThrow()
  })
})

describe('saving a theme', () => {
  it('writes one file, tells it once, and never over another by chance', async () => {
    const first = await library.save({ theme: TOKYO })
    expect(first.id).toBe('tokyo')
    expect(JSON.parse(readFileSync(path.join(folder, 'tokyo.json'), 'utf8'))).toEqual(TOKYO)
    const second = await library.save({ theme: TOKYO })
    expect(second.id).toBe('tokyo-2')
    await expect(library.save({ id: 'tokyo', theme: TOKYO })).rejects.toThrow('already')
    const third = await library.save({
      id: 'tokyo',
      theme: { ...TOKYO, name: 'Again' },
      replace: true,
    })
    expect(third).toMatchObject({ id: 'tokyo', name: 'Again' })
    await wait(400)
    expect(told.map((one) => one.changed.map((theme) => theme.name))).toEqual([
      ['Tokyo'],
      ['Tokyo'],
      ['Again'],
    ])
  })

  it('makes a folder for a program and pictures, and names the program when the file does not', async () => {
    const theme = await library.save({
      theme: { ...TOKYO, wallpaper: { still: '#000000' } },
      program: PAINT,
    })
    expect(theme.problems).toEqual([])
    expect(theme.sides.dark?.wallpaper).toMatchObject({
      kind: 'program',
      program: 'wallpaper.glsl',
    })
    expect(readdirSync(path.join(folder, 'tokyo')).toSorted()).toEqual([
      'theme.json',
      'wallpaper.glsl',
    ])
    const next = await library.save({
      id: 'tokyo',
      replace: true,
      theme: { ...TOKYO, wallpaper: { picture: 'city.png' } },
      pictures: [{ name: 'city.png', data: PNG.toString('base64') }],
    })
    expect(next.problems).toEqual([])
    expect(next.sides.dark?.wallpaper).toMatchObject({ kind: 'picture', picture: 'city.png' })
  })

  it('turns a single file into a folder when it gets a program', async () => {
    await library.save({ theme: TOKYO })
    const theme = await library.save({ id: 'tokyo', replace: true, theme: TOKYO, program: PAINT })
    expect(theme.sides.dark?.wallpaper?.kind).toBe('program')
    expect(readdirSync(folder)).toEqual(['tokyo'])
    expect(await ids()).toEqual(['tokyo'])
  })

  it('never writes over another theme whose file happens to be called so', async () => {
    put('a b.json', { ...TOKYO, name: 'First' })
    put('a-b.json', { ...TOKYO, name: 'Second' })
    put('Tokyo.json', { ...TOKYO, name: 'Loud' })
    put('tokyo/theme.json', { ...TOKYO, name: 'Folder' })
    const { themes } = await library.list()
    const id = (name: string) => themes.find((theme) => theme.name === name)!.id
    expect([id('First'), id('Second')]).toEqual(['a-b-2', 'a-b'])
    await library.delete(id('Second'))
    put('a-b.json', { ...TOKYO, name: 'Not a theme we know yet' })
    expect((await library.save({ theme: { ...TOKYO, name: 'A b' } })).id).not.toBe('a-b')
    await expect(library.save({ id: 'a-b', theme: TOKYO })).rejects.toThrow('already')
    await library.delete(id('Folder'))
    const next = await library.save({ theme: TOKYO })
    expect(next.path).not.toMatch(/^tokyo\.json$/i)
    const kept = JSON.parse(readFileSync(path.join(folder, 'Tokyo.json'), 'utf8'))
    expect(kept.name).toBe('Loud')
  })

  it('writes a program into the file it belongs to, and asks when that is not said', async () => {
    const theme = {
      name: 'Two',
      look: 'both',
      dark: { ...TOKYO, wallpaper: { program: 'a.glsl' } },
      light: { base: '#fafafa', text: '#202020', wallpaper: { program: 'b.glsl' } },
    }
    const first = PAINT
    const second = PAINT.replace('base', 'accent')
    await library.save({ theme, programs: { 'a.glsl': first, 'b.glsl': first } })
    await expect(
      library.save({ id: 'two', replace: true, theme, program: second }),
    ).rejects.toThrow('"a.glsl" and "b.glsl"')
    await expect(
      library.save({ id: 'two', replace: true, theme, programs: { 'c.glsl': second } }),
    ).rejects.toThrow('"c.glsl"')
    const saved = await library.save({
      id: 'two',
      replace: true,
      theme,
      programs: { 'b.glsl': second },
    })
    expect(saved.programs).toEqual({ 'a.glsl': first, 'b.glsl': second })
  })

  it('keeps a wrong theme and says what is wrong', async () => {
    const theme = await library.save({ theme: { ...TOKYO, text: 'white', accent: '#20243a' } })
    expect(theme.problems.map((one) => [one.key, one.kind])).toEqual([
      ['text', 'error'],
      ['accent', 'corrected'],
    ])
  })

  it('refuses the app’s own look, names no file can have, and what is too large', async () => {
    await expect(library.save({ id: 'syntax', theme: TOKYO, replace: true })).rejects.toThrow(
      'Syntax',
    )
    await expect(library.save({ id: 'con', theme: TOKYO })).rejects.toThrow('id')
    await expect(
      library.save({ theme: { ...TOKYO, more: 'x'.repeat(THEME_LIMITS.fileBytes) } }),
    ).rejects.toThrow('64 KB')
    for (const name of ['../a.png', 'a/b.png', 'a.svg'])
      await expect(
        library.save({ theme: TOKYO, pictures: [{ name, data: PNG.toString('base64') }] }),
        name,
      ).rejects.toThrow('name')
    await expect(
      library.save({ theme: TOKYO, pictures: [{ name: 'a.png', data: 'AAAA' }] }),
    ).rejects.toThrow('not a PNG')
    expect(readdirSync(folder)).toEqual([])
  })
})

describe('copying and deleting', () => {
  it('copies a theme with what belongs to it', async () => {
    put('rain/theme.json', { ...TOKYO, wallpaper: { program: 'rain.glsl', picture: 'city.png' } })
    put('rain/rain.glsl', PAINT)
    put('rain/city.png', PNG)
    put('rain/private.txt', 'not copied')
    const copy = await library.duplicate({ id: 'rain', name: 'Rain two' })
    expect(copy).toMatchObject({ id: 'rain-two', name: 'Rain two', problems: [] })
    expect(readdirSync(path.join(folder, 'rain-two')).toSorted()).toEqual([
      'city.png',
      'rain.glsl',
      'theme.json',
    ])
    expect((await library.duplicate({ id: 'rain-two', name: 'Rain two' })).id).toBe('rain-two-2')
  })

  it('starts a theme from the app’s own look', async () => {
    const copy = await library.duplicate({ id: 'syntax', name: 'Mine' })
    expect(copy).toMatchObject({ id: 'mine', name: 'Mine', problems: [] })
    expect(copy.sides.dark?.base).toBe('#131313')
    expect(copy.sides.light?.base).toBe('#ffffff')
  })

  it('starts one from any theme the app brings, with its wallpaper program', async () => {
    const copy = await library.duplicate({ id: 'pines', name: 'My Pines' })
    expect(copy).toMatchObject({ id: 'my-pines', path: 'my-pines/theme.json', problems: [] })
    expect(Object.keys(copy.programs)).toHaveLength(1)
    expect(readdirSync(path.join(folder, 'my-pines'))).toHaveLength(2)
    await expect(library.delete('pines')).rejects.toThrow('comes with the app')
  })

  it('lets a theme be called what one of the app’s is, under an id of its own', async () => {
    const own = await library.save({ theme: { ...TOKYO, name: 'Paper' } })
    expect(own).toMatchObject({ id: 'paper-2', name: 'Paper', path: 'paper-2.json' })
  })

  it('deletes a theme and nothing else', async () => {
    put('a.json', TOKYO)
    put('b/theme.json', TOKYO)
    await library.list()
    await library.delete('b')
    expect(readdirSync(folder)).toEqual(['a.json'])
    await expect(library.delete('b')).rejects.toThrow('no theme')
    await expect(library.delete('syntax')).rejects.toThrow('Syntax')
    expect(told.flatMap((one) => one.removed)).toEqual(['b'])
  })
})

it('reads the size of every kind of picture it serves', () => {
  expect(pictureKind(PNG)).toEqual({ mimeType: 'image/png', width: 1, height: 1 })
  const jpeg = Buffer.from('ffd8ffe000040000ffc0001108012c019003012200021101031101', 'hex')
  expect(pictureKind(jpeg)).toEqual({ mimeType: 'image/jpeg', width: 400, height: 300 })
  const webp = Buffer.alloc(30)
  webp.write('RIFF', 0, 'latin1')
  webp.write('WEBPVP8X', 8, 'latin1')
  webp.writeUIntLE(1919, 24, 3)
  webp.writeUIntLE(1079, 27, 3)
  expect(pictureKind(webp)).toEqual({ mimeType: 'image/webp', width: 1920, height: 1080 })
  for (const bad of [Buffer.alloc(0), Buffer.from('GIF89a'), Buffer.from([0xff, 0xd8, 0xff])])
    expect(pictureKind(bad)).toBeUndefined()
})
