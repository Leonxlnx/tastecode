import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { NAME_MAX, PICTURE_MAX, pictureOf, profileOf, profileStore } from './profile'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder() {
  const made = mkdtempSync(join(tmpdir(), 'profile-'))
  folders.push(made)
  return made
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([1, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
])
const png = `data:image/png;base64,${PNG.toString('base64')}`
const webp = `data:image/webp;base64,${WEBP.toString('base64')}`

describe('the profile picture', () => {
  it('keeps a PNG or WebP data URL whose bytes are one', () => {
    expect(pictureOf(png)).toBe(png)
    expect(pictureOf(webp)).toBe(webp)
  })

  it('refuses another kind, a lying type, a link and a huge picture', () => {
    const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`
    expect(pictureOf(svg)).toBeUndefined()
    expect(pictureOf(`data:image/jpeg;base64,${PNG.toString('base64')}`)).toBeUndefined()
    expect(pictureOf('https://example.com/me.png')).toBeUndefined()
    const huge = Buffer.concat([PNG, Buffer.alloc(PICTURE_MAX)]).toString('base64')
    expect(pictureOf(`data:image/png;base64,${huge}`)).toBeUndefined()
    const fits = Buffer.concat([PNG, Buffer.alloc(30_000)]).toString('base64')
    expect(pictureOf(`data:image/png;base64,${fits}`)).toBeDefined()
    expect(pictureOf(`${png}<script>`)).toBeUndefined()
    expect(pictureOf(42)).toBeUndefined()
  })
})

describe('the profile', () => {
  it('tidies the name and drops a bad picture', () => {
    expect(profileOf({ name: '  Ada \n Lovelace ', picture: 'nope' })).toEqual({
      name: 'Ada Lovelace',
    })
    expect(profileOf({ name: 'x'.repeat(NAME_MAX + 20) }).name).toHaveLength(NAME_MAX)
    expect(profileOf(null)).toEqual({ name: '' })
  })

  it('is empty when its file is missing or broken', () => {
    const at = folder()
    expect(profileStore(at).load()).toEqual({ name: '' })
    writeFileSync(join(at, 'profile.json'), '{not json')
    expect(profileStore(at).load()).toEqual({ name: '' })
  })

  it('ignores a file far too big to be a profile', () => {
    const at = folder()
    writeFileSync(join(at, 'profile.json'), JSON.stringify({ name: 'x', more: 'y'.repeat(2e6) }))
    expect(profileStore(at).load()).toEqual({ name: '' })
  })

  it('saves to profile.json and reads it back after a restart', () => {
    const at = folder()
    profileStore(at).save({ name: 'Ada', picture: png })
    expect(JSON.parse(readFileSync(join(at, 'profile.json'), 'utf8'))).toEqual({
      name: 'Ada',
      picture: png,
    })
    expect(profileStore(at).load()).toEqual({ name: 'Ada', picture: png })
  })

  it('tells every window that watches, and stops telling one that left', () => {
    const store = profileStore(folder())
    const first: unknown[] = []
    const second: unknown[] = []
    store.watch((profile) => first.push(profile))
    const leave = store.watch((profile) => second.push(profile))
    store.save({ name: 'Ada' })
    leave()
    store.save({ name: 'Grace' })
    expect(first).toEqual([{ name: '' }, { name: 'Ada' }, { name: 'Grace' }])
    expect(second).toEqual([{ name: '' }, { name: 'Ada' }])
  })

  it('keeps the profile in memory when it has no folder', () => {
    const store = profileStore(undefined)
    store.save({ name: 'Ada' })
    expect(store.load()).toEqual({ name: 'Ada' })
  })
})
