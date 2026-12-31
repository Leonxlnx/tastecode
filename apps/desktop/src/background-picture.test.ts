import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { NativeImage } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  asksForBackground,
  backgroundResponse,
  keptBackground,
  pictureBySystem,
} from './background-picture.js'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})
const folder = () => {
  const made = mkdtempSync(path.join(tmpdir(), 'background-picture-'))
  folders.push(made)
  return made
}
const ADDRESS = 'tastecode-attachment://background/one'

describe('the kept background, as a page asks for it', () => {
  it('knows its own addresses from those of picked files', () => {
    expect(asksForBackground(ADDRESS)).toBe(true)
    expect(asksForBackground('tastecode-attachment://preview/a/b')).toBe(false)
    expect(asksForBackground('https://background/one')).toBe(false)
    expect(asksForBackground('nonsense')).toBe(false)
  })

  it('is the copy made for drawing, else the picture', async () => {
    const at = folder()
    expect(await keptBackground(at)).toBeUndefined()
    writeFileSync(path.join(at, 'background.jpeg'), 'picture')
    expect(await keptBackground(at)).toMatchObject({ mimeType: 'image/jpeg', size: 7 })
    writeFileSync(path.join(at, 'background-shown.webp'), 'blurred')
    expect(await keptBackground(at)).toMatchObject({
      path: path.join(at, 'background-shown.webp'),
      mimeType: 'image/webp',
    })
  })

  it('answers with that file alone, whatever stands in the address', async () => {
    const at = folder()
    writeFileSync(path.join(at, 'background.webp'), 'picture')
    writeFileSync(path.join(at, 'secret.png'), 'secret')
    for (const asked of [
      ADDRESS,
      'tastecode-attachment://background/../secret.png',
      `tastecode-attachment://background/${encodeURIComponent(path.join(at, 'secret.png'))}`,
    ]) {
      const response = await backgroundResponse(at, new Request(asked))
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('image/webp')
      expect(await response.text()).toBe('picture')
    }
  })

  it('is not found when nothing is kept', async () => {
    expect((await backgroundResponse(folder(), new Request(ADDRESS))).status).toBe(404)
  })
})

describe('a picture only the system can open', () => {
  const image = (empty: boolean) =>
    ({ isEmpty: () => empty, toJPEG: () => Buffer.from('jpeg') }) as unknown as NativeImage
  const heic = path.resolve('IMG_0001.HEIC')

  it('comes back as a JPEG, in the largest size the system makes', async () => {
    const thumbnail = vi.fn(async (_file: string, { width }: { width: number }) => {
      if (width > 1920) throw new Error('too large')
      return image(false)
    })
    expect(await pictureBySystem(heic, thumbnail)).toBe(
      `data:image/jpeg;base64,${Buffer.from('jpeg').toString('base64')}`,
    )
    expect(thumbnail.mock.calls.map(([, size]) => size.width)).toEqual([3840, 2560, 1920])
  })

  it('is nothing where the system cannot read it', async () => {
    expect(
      await pictureBySystem(heic, async () => {
        throw new Error('unsupported')
      }),
    ).toBeUndefined()
    expect(await pictureBySystem(heic, async () => image(true))).toBeUndefined()
  })

  it('asks for no other kind of file, no relative one and none of another computer', async () => {
    const thumbnail = vi.fn(async () => image(false))
    for (const file of [
      path.resolve('notes.txt'),
      path.resolve('photo.png'),
      'IMG_0001.HEIC',
      '\\\\server\\share\\IMG_0001.HEIC',
      '//server/share/IMG_0001.HEIC',
      42,
      undefined,
    ])
      expect(await pictureBySystem(file, thumbnail)).toBeUndefined()
    expect(thumbnail).not.toHaveBeenCalled()
  })
})
