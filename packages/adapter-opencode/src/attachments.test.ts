import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { openCodePromptParts, openCodeV2Files } from './attachments.js'

describe('OpenCode attachments', () => {
  const folder = path.join('attachments')

  it('sends images and PDFs with their mime type and other files for the Read tool', () => {
    const image = path.resolve(folder, 'Shot.PNG')
    const pdf = path.resolve(folder, 'spec.pdf')
    const notes = path.resolve(folder, 'notes.md')
    expect(openCodePromptParts('Look', [image, pdf, notes])).toEqual([
      { type: 'text', text: 'Look' },
      { type: 'file', mime: 'image/png', filename: 'Shot.PNG', url: pathToFileURL(image).href },
      { type: 'file', mime: 'application/pdf', filename: 'spec.pdf', url: pathToFileURL(pdf).href },
      { type: 'file', mime: 'text/plain', filename: 'notes.md', url: pathToFileURL(notes).href },
    ])
    expect(openCodePromptParts('Plain', [])).toEqual([{ type: 'text', text: 'Plain' }])
  })

  it('sends a voice message as sound to a model that hears, else for the Read tool', () => {
    const voice = path.resolve(folder, '1b2c-voice-message-3200ms.wav')
    const song = path.resolve(folder, 'song.wav')
    const kinds = (hears?: boolean) =>
      openCodePromptParts('', [voice, song], hears).map((part) => 'mime' in part && part.mime)
    expect(kinds(true)).toEqual([false, 'audio/wav', 'text/plain'])
    expect(kinds()).toEqual([false, 'text/plain', 'text/plain'])
  })

  it('adds v2 files only when there are attachments', () => {
    const image = path.resolve(folder, 'shot.png')
    expect(openCodeV2Files([])).toEqual({})
    expect(openCodeV2Files([image])).toEqual({
      files: [{ uri: pathToFileURL(image).href, name: 'shot.png' }],
    })
  })
})
