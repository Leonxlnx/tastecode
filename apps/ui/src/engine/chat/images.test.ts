import { describe, expect, it, vi } from 'vitest'
import type { Connection } from '../core/types'
import { readImage, withPaths } from './images'
import { sentWords, userParts } from './items'

const asked = { id: 'ask-1', chat: 'chat-1', path: 'C:\\shots\\a.png' }

describe('readImage (chat.image)', () => {
  it("reads the picture from the chat's messages on the server, as a data URL", async () => {
    const request = vi.fn(async () => ({ mimeType: 'image/png', data: 'AAAA' }))
    const answer = await readImage(request as unknown as Connection['request'], 'thread-1', asked)
    expect(request).toHaveBeenCalledWith('attachments.read', {
      threadId: 'thread-1',
      path: 'C:\\shots\\a.png',
    })
    expect(answer).toEqual({ type: 'chat.image', id: 'ask-1', url: 'data:image/png;base64,AAAA' })
  })

  it('answers with nothing when the server refuses, it is not an image, or the chat has no thread', async () => {
    const refused = vi.fn(async () => {
      throw new Error('not one of this chat’s')
    })
    expect(await readImage(refused as unknown as Connection['request'], 'thread-1', asked)).toEqual(
      { type: 'chat.image', id: 'ask-1' },
    )
    const text = vi.fn(async () => ({ mimeType: 'text/plain', data: 'AAAA' }))
    expect(await readImage(text as unknown as Connection['request'], 'thread-1', asked)).toEqual({
      type: 'chat.image',
      id: 'ask-1',
    })
    const never = vi.fn()
    expect(await readImage(never as unknown as Connection['request'], undefined, asked)).toEqual({
      type: 'chat.image',
      id: 'ask-1',
    })
    expect(never).not.toHaveBeenCalled()
  })
})

describe('where pictures were saved', () => {
  it('a message read from the server names each picture by its path', () => {
    expect(userParts({ text: 'look', attachments: ['/tmp/one.png', '/tmp/notes.txt'] })).toEqual([
      { image: 'one.png', path: '/tmp/one.png' },
      { file: 'notes.txt', path: '/tmp/notes.txt' },
      { text: 'look' },
    ])
  })

  it('puts what the words name back where it stood among them', () => {
    const words = 'use the logo from [Image 1] on [Image 2], as [File: notes.txt] says'
    const attachments = ['/s/1.png', '/s/2.png', '/w/notes.txt']
    const parts = userParts({ text: words, attachments })
    expect(parts).toEqual([
      { text: 'use the logo from ' },
      { image: '1.png', path: '/s/1.png' },
      { text: ' on ' },
      { image: '2.png', path: '/s/2.png' },
      { text: ', as ' },
      { file: 'notes.txt', path: '/w/notes.txt' },
      { text: ' says' },
    ])
    expect(sentWords(parts)).toBe(words)
    // Not all of them are named: the name there is only a word.
    expect(userParts({ text: 'like [Image 1]', attachments: ['/s/1.png', '/s/2.png'] })).toEqual([
      { image: '1.png', path: '/s/1.png' },
      { image: '2.png', path: '/s/2.png' },
      { text: 'like [Image 1]' },
    ])
  })

  it('knows a voice message by its name, and puts it back where it stood', () => {
    const [first, second] = ['/a/1b-voice-message-3200ms.wav', '/a/2c-voice-message-65400ms.wav']
    const words = 'as in [Voice message 0:03] but like [Voice message 1:05]'
    const parts = userParts({ text: words, attachments: [first, second] })
    expect(parts).toEqual([
      { text: 'as in ' },
      { file: '1b-voice-message-3200ms.wav', path: first },
      { text: ' but like ' },
      { file: '2c-voice-message-65400ms.wav', path: second },
    ])
    expect(sentWords(parts)).toBe(words)
    // Shown as it was sent: each takes the path it was saved at, a file keeps its own.
    expect(
      withPaths(
        [
          { file: 'voice-message-3200ms.wav' },
          { file: 'a.ts', path: '/w/a.ts' },
          { image: 'x.png' },
        ],
        { attachments: ['/a/x.png', '/w/a.ts', first] },
      ),
    ).toEqual([
      { file: 'voice-message-3200ms.wav', path: first },
      { file: 'a.ts', path: '/w/a.ts' },
      { image: 'x.png', path: '/a/x.png' },
    ])
  })

  it('names nothing in the words when all of it comes before them, or after', () => {
    const [image, file, text] = [{ image: 'a.png' }, { file: 'b.ts' }, { text: 'look ' }]
    expect(sentWords([image, file, text])).toBe('look ')
    expect(sentWords([text, image, { text: ' ' }, file, { text: ' ' }])).toBe('look   ')
    expect(sentWords([image, { text: ' ' }, file])).toBe(' ')
    expect(sentWords([image, text, file])).toBe('[Image 1]look [File: b.ts]')
  })

  it('a picture another app kept inside the message is drawn from there', () => {
    const picture = 'data:image/png;base64,iVBOR/w0KGgo='
    expect(
      userParts({ text: 'look', attachments: [picture, 'data:application/pdf;base64,JVBE/Ri0='] }),
    ).toEqual([{ image: 'Image', thumb: picture }, { file: 'File' }, { text: 'look' }])
  })

  it('a message shown as it was sent takes the paths in order, its previews kept', () => {
    const shown = [
      { text: 'before ' },
      { image: 'a.png', thumb: 'data:image/jpeg;base64,x' },
      { text: ' between ' },
      { image: 'b.png' },
      { file: 'notes.txt' },
    ]
    expect(withPaths(shown, { attachments: ['/s/1.png', '/s/notes.txt', '/s/2.png'] })).toEqual([
      { text: 'before ' },
      { image: 'a.png', thumb: 'data:image/jpeg;base64,x', path: '/s/1.png' },
      { text: ' between ' },
      { image: 'b.png', path: '/s/2.png' },
      { file: 'notes.txt' },
    ])
    expect(withPaths(shown, {})).toBe(shown)
  })
})
