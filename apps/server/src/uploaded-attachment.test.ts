import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  imageFileName,
  keepPicture,
  materializeAttachment,
  MAX_ATTACHMENT_BYTES,
  readAttachmentImage,
} from './uploaded-attachment.js'

const directories: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, maxRetries: 5, retryDelay: 100 })),
  )
})

describe('remote attachment materialization', () => {
  it('writes decoded data under a private generated name', async () => {
    const directory = await temporaryDirectory()
    const target = await materializeAttachment(
      { name: '../references\\design notes.txt', data: Buffer.from('hello').toString('base64') },
      directory,
    )

    expect(path.dirname(target)).toBe(directory)
    expect(path.basename(target)).toMatch(/^[\da-f-]+-design notes\.txt$/)
    expect(readFileSync(target, 'utf8')).toBe('hello')
    if (process.platform !== 'win32') expect(statSync(target).mode & 0o777).toBe(0o600)
  })

  it('keeps a picture given as a data URL once, whichever message it is in', async () => {
    const directory = path.join(await temporaryDirectory(), 'imported', 'pictures')
    const url = `data:image/jpeg;base64,${Buffer.from('jpeg bytes').toString('base64')}`
    const [kept, again] = await Promise.all([
      keepPicture(url, directory),
      keepPicture(url, directory),
    ])
    expect(again).toBe(kept)
    expect(path.basename(kept!)).toBe('image.jpg')
    expect(await readAttachmentImage(kept!)).toEqual({
      mimeType: 'image/jpeg',
      data: Buffer.from('jpeg bytes').toString('base64'),
    })
    const other = `data:image/jpeg;base64,${Buffer.from('other bytes').toString('base64')}`
    expect(await keepPicture(other, directory)).not.toBe(kept)
  })

  it('keeps nothing it could not read back as a picture', async () => {
    const directory = await temporaryDirectory()
    for (const url of [
      'data:application/pdf;base64,AAAA',
      'data:image/svg+xml;base64,AAAA',
      'data:image/tiff;base64,AAAA',
      'data:image/png,not-base64',
      'data:image/png;base64,not base64',
    ])
      expect(await keepPicture(url, directory)).toBeUndefined()
    expect(readdirSync(directory)).toEqual([])
  })

  it('rejects malformed and oversized payloads', async () => {
    const directory = await temporaryDirectory()

    await expect(
      materializeAttachment({ name: 'bad.txt', data: 'not base64' }, directory),
    ).rejects.toThrow('valid base64')
    await expect(
      materializeAttachment(
        { name: 'large.bin', data: Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString('base64') },
        directory,
      ),
    ).rejects.toThrow('25 MB')
  })

  it.skipIf(process.platform === 'win32')(
    'keeps the default directory per user instead of one shared temp name',
    async () => {
      const target = await materializeAttachment({
        name: 'image.png',
        data: Buffer.from('png').toString('base64'),
      })
      await rm(target)

      expect(path.dirname(target)).toBe(
        path.join(os.tmpdir(), `tastecode-attachments-${process.getuid!()}`),
      )
      expect(statSync(path.dirname(target)).mode & 0o777).toBe(0o700)
    },
  )

  it.skipIf(process.platform === 'win32')(
    'refuses a directory another local user created or redirected first',
    async () => {
      // Another user could replace or delete the file before the agent reads it.
      const parent = await temporaryDirectory()
      const squatted = path.join(parent, 'squatted')
      mkdirSync(squatted)
      chmodSync(squatted, 0o777)
      vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1)
      const data = Buffer.from('hello').toString('base64')
      await expect(materializeAttachment({ name: 'a.txt', data }, squatted)).rejects.toThrow(
        'owned by another user',
      )
      vi.restoreAllMocks()

      const target = path.join(parent, 'target')
      const link = path.join(parent, 'link')
      mkdirSync(target)
      symlinkSync(target, link)
      await expect(materializeAttachment({ name: 'a.txt', data }, link)).rejects.toThrow(/symlink/)
      // A directory of the user's own that was left writable is tightened.
      await materializeAttachment({ name: 'a.txt', data }, squatted)
      expect(statSync(squatted).mode & 0o777).toBe(0o700)
    },
  )
})

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'harness-attachment-test-'))
  directories.push(directory)
  return directory
}

describe('the name of a saved picture', () => {
  // An agent reads the kind from the extension: SVG text called image.png can't be opened.
  it('has the extension of its kind, and png only for a PNG or a kind nobody knows', () => {
    expect(
      ['image/png', 'image/jpeg', 'image/svg+xml', 'image/avif', 'image/tiff'].map(imageFileName),
    ).toEqual(['image.png', 'image.jpg', 'image.svg', 'image.avif', 'image.tiff'])
    expect(imageFileName('image/x-icon')).toBe('image.ico')
    expect(imageFileName('image/vnd.microsoft.icon')).toBe('image.ico')
    expect(imageFileName('image/svg+xml; charset=utf-8')).toBe('image.svg')
    expect(imageFileName('')).toBe('image.png')
  })
})

describe('reading an attached image', () => {
  it('returns an image with its type and refuses anything else', async () => {
    const directory = await temporaryDirectory()
    const image = path.join(directory, 'Shot.PNG')
    await writeFile(image, 'png')
    await expect(readAttachmentImage(image)).resolves.toEqual({
      mimeType: 'image/png',
      data: Buffer.from('png').toString('base64'),
    })
    const text = path.join(directory, 'notes.txt')
    await writeFile(text, 'secret')
    await expect(readAttachmentImage(text)).rejects.toThrow('only images')
    mkdirSync(path.join(directory, 'folder.png'))
    await expect(readAttachmentImage(path.join(directory, 'folder.png'))).rejects.toThrow(
      'not a file',
    )
  })
})
