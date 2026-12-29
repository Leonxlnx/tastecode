import { randomUUID } from 'node:crypto'
import { chmodSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  imageFileName,
  keepPicture,
  KeptAttachments,
  materializeAttachment,
  MAX_ATTACHMENT_BYTES,
  readAttachment,
  temporaryAttachments,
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
    expect(await readAttachment(kept!)).toEqual({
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
    'names the temp folder per user instead of one shared name',
    async () => {
      const target = await materializeAttachment(
        { name: 'image.png', data: Buffer.from('png').toString('base64') },
        temporaryAttachments(),
      )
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

describe('files kept beside the database', () => {
  const picture = { name: 'image.png', data: Buffer.from('png').toString('base64') }

  it('brings over what an earlier build left in the temp folder, and finds it by its old path', async () => {
    const root = await temporaryDirectory()
    const earlier = path.join(root, 'temp')
    const directory = path.join(root, 'attachments')
    const old = await materializeAttachment(picture, earlier)
    await writeFile(path.join(earlier, 'notes.txt'), 'not one of ours')
    const kept = new KeptAttachments(directory, earlier)
    // There already: read where the chat says it is.
    expect(kept.find(old)).toBe(old)

    await kept.carryOver()
    await kept.carryOver()
    expect(readdirSync(directory)).toEqual([path.basename(old)])
    expect(kept.find(old)).toBe(old)

    // The system cleans its folder.
    await rm(earlier, { recursive: true })
    const found = kept.find(old)
    expect(path.dirname(found)).toBe(directory)
    expect(readFileSync(found, 'utf8')).toBe('png')
    await kept.carryOver()
    expect(kept.find(old)).toBe(found)
  })

  it('leaves the path of anything else alone', async () => {
    const root = await temporaryDirectory()
    const kept = new KeptAttachments(path.join(root, 'attachments'), path.join(root, 'temp'))
    for (const file of ['tastecode://creatify', path.join(root, 'gone.png')])
      expect(kept.find(file)).toBe(file)
    await kept.carryOver()
    expect(readdirSync(root)).toEqual([])
  })

  it('removes only files of its own', async () => {
    const root = await temporaryDirectory()
    const earlier = path.join(root, 'temp')
    const directory = path.join(root, 'attachments')
    const old = await materializeAttachment(picture, earlier)
    const kept = new KeptAttachments(directory, earlier)
    await kept.carryOver()
    const saved = await kept.save(picture)
    const mine = path.join(root, path.basename(saved))
    await writeFile(mine, 'mine')
    const stays = await kept.save(picture)

    await kept.remove([old, saved, mine])
    expect(readdirSync(earlier)).toEqual([])
    expect(readdirSync(directory)).toEqual([path.basename(stays)])
    expect(readFileSync(mine, 'utf8')).toBe('mine')
  })
})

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

describe('reading an attached image or voice message', () => {
  it('returns either with its type and refuses anything else', async () => {
    const directory = await temporaryDirectory()
    const image = path.join(directory, 'Shot.PNG')
    await writeFile(image, 'png')
    await expect(readAttachment(image)).resolves.toEqual({
      mimeType: 'image/png',
      data: Buffer.from('png').toString('base64'),
    })
    const voice = path.join(directory, `${randomUUID()}-voice-message-3200ms.wav`)
    await writeFile(voice, 'wav')
    await expect(readAttachment(voice)).resolves.toEqual({
      mimeType: 'audio/wav',
      data: Buffer.from('wav').toString('base64'),
    })
    const song = path.join(directory, 'song.wav')
    await writeFile(song, 'wav')
    await expect(readAttachment(song)).rejects.toThrow('only images')
    const text = path.join(directory, 'notes.txt')
    await writeFile(text, 'secret')
    await expect(readAttachment(text)).rejects.toThrow('only images')
    mkdirSync(path.join(directory, 'folder.png'))
    await expect(readAttachment(path.join(directory, 'folder.png'))).rejects.toThrow('not a file')
  })
})
