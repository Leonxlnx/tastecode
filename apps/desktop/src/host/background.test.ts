import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BACKGROUND_PICTURE_MAX } from '@yolren/contracts'
import { backgroundOf, backgroundStore } from './background'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder() {
  const made = mkdtempSync(join(tmpdir(), 'background-'))
  folders.push(made)
  return made
}

const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70])
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from([1, 0, 0, 0]),
  Buffer.from('WEBPVP8 '),
])
const url = (kind: string, bytes: Buffer) => `data:image/${kind};base64,${bytes.toString('base64')}`

describe('a background picture', () => {
  it('is a PNG, JPEG or WebP data URL whose bytes are one', () => {
    expect(backgroundOf(url('png', PNG))?.kind).toBe('png')
    expect(backgroundOf(url('jpeg', JPEG))?.kind).toBe('jpeg')
    expect(backgroundOf(url('webp', WEBP))?.bytes.equals(WEBP)).toBe(true)
  })

  it('is never an SVG, a lying type, an address, a script or too big', () => {
    expect(backgroundOf(url('svg+xml', Buffer.from('<svg/>')))).toBeUndefined()
    expect(backgroundOf(url('jpeg', PNG))).toBeUndefined()
    expect(backgroundOf(url('gif', Buffer.from('GIF89a')))).toBeUndefined()
    expect(backgroundOf('https://example.com/sky.png')).toBeUndefined()
    expect(backgroundOf('file:///C:/sky.png')).toBeUndefined()
    expect(backgroundOf(`${url('png', PNG)}<script>`)).toBeUndefined()
    expect(backgroundOf(42)).toBeUndefined()
    const huge = Buffer.concat([PNG, Buffer.alloc(BACKGROUND_PICTURE_MAX)])
    expect(backgroundOf(url('png', huge))).toBeUndefined()
  })
})

describe('the background store', () => {
  it('has no picture when nothing was kept or the file is broken', () => {
    const at = folder()
    expect(backgroundStore(at).load()).toBeUndefined()
    writeFileSync(join(at, 'background.png'), 'not a picture')
    expect(backgroundStore(at).load()).toBeUndefined()
  })

  it('copies the picture into its folder and reads it back after a restart', () => {
    const at = folder()
    expect(backgroundStore(at).save(url('webp', WEBP))).toBe(true)
    expect(readFileSync(join(at, 'background.webp')).equals(WEBP)).toBe(true)
    expect(backgroundStore(at).load()).toBe(url('webp', WEBP))
  })

  it('keeps one picture: a new one replaces the old file', () => {
    const at = folder()
    const store = backgroundStore(at)
    store.save(url('png', PNG))
    store.save(url('jpeg', JPEG))
    expect(readdirSync(at)).toEqual(['background.jpeg'])
    expect(backgroundStore(at).load()).toBe(url('jpeg', JPEG))
  })

  it('removes the file for null, and it stays gone after a restart', () => {
    const at = folder()
    const store = backgroundStore(at)
    store.save(url('png', PNG))
    expect(store.save(null)).toBe(true)
    expect(store.load()).toBeUndefined()
    expect(existsSync(join(at, 'background.png'))).toBe(false)
    expect(backgroundStore(at).load()).toBeUndefined()
  })

  it('refuses what is not a picture and keeps the one it has', () => {
    const at = folder()
    const store = backgroundStore(at)
    store.save(url('png', PNG))
    expect(store.save('https://example.com/sky.png')).toBe(false)
    expect(store.save(undefined)).toBe(false)
    expect(store.load()).toBe(url('png', PNG))
  })

  it('tells every window that watches, and stops telling one that left', () => {
    const store = backgroundStore(folder())
    const first: unknown[] = []
    const second: unknown[] = []
    store.watch((picture) => first.push(picture))
    const leave = store.watch((picture) => second.push(picture))
    store.save(url('png', PNG))
    leave()
    store.save(null)
    expect(first).toEqual([undefined, url('png', PNG), undefined])
    expect(second).toEqual([undefined, url('png', PNG)])
  })

  it('keeps a copy for drawing beside the picture, and lets it go with it', () => {
    const at = folder()
    const store = backgroundStore(at)
    store.save(url('jpeg', JPEG))
    expect(store.saveShown(url('webp', WEBP))).toBe(true)
    expect(readdirSync(at).toSorted()).toEqual(['background-shown.webp', 'background.jpeg'])
    // Only the picture itself is ever handed out to be worked on again.
    expect(backgroundStore(at).load()).toBe(url('jpeg', JPEG))
    expect(store.saveShown('https://example.com/sky.png')).toBe(false)
    expect(existsSync(join(at, 'background-shown.webp'))).toBe(true)
    // Another picture: a copy of the last one is never drawn for it.
    store.save(url('png', PNG))
    expect(readdirSync(at)).toEqual(['background.png'])
    store.saveShown(url('webp', WEBP))
    store.saveShown(null)
    expect(readdirSync(at)).toEqual(['background.png'])
  })

  it('keeps the picture in memory when it has no folder', () => {
    const store = backgroundStore(undefined)
    store.save(url('png', PNG))
    expect(store.load()).toBe(url('png', PNG))
  })
})
