import { ATTACHED_FILES_HEADING, EDITOR_PLACE_END } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { mentions } from './subagent-broker.js'
import { formAnswers, typedWords } from './typed-words.js'

const names = (message: string) => mentions(typedWords(message), 'Codex')

describe('what the user typed of a message', () => {
  it('is all of an ordinary one', () => {
    const message = 'Let Codex check this.\n\n- first `src/a`\n- then the rest, v5.5 too'
    expect(typedWords(message)).toBe(message)
    expect(names('Use `codex` for the review.')).toBe(true)
    expect(names('Ask codex.')).toBe(true)
  })

  it.each([
    ['a log', 'Fix this:\n\n```\nCodex adapter failed\n```\nThanks'],
    ['a log with fences in it', 'Fix:\n````\n```\nCodex\n```\nCodex\n````'],
    ['a block that says its language', 'Fix:\n~~~log\nCodex\n~~~'],
    ['a block that is not closed', 'Fix:\n```\nCodex'],
    ['a quote', 'Is this right?\n> Codex does it\nTell me.'],
    ['a pasted file', `Read this.${ATTACHED_FILES_HEADING}- codex notes, its text:\nCodex`],
    ['the mark of a file', 'Read [File: ask codex now.md] and go on.'],
    [
      'a picture that is not attached',
      'See [codex 1.png: E:/my shots/codex 1.png] (not attached: no images here) first.',
    ],
    ['an address', 'Look at https://github.com/openai/codex/issues/5 please.'],
    ['a file', 'Fix packages/codex/src/run.ts:12, codex.md and E:\\\\codex\\\\a.json'],
    // As the editor and a review write them: any path the user has code of.
    [
      'code from the editor',
      `In packages/codex/Makefile, line 3${EDITOR_PLACE_END}\n\`\`\`\nall:\n\`\`\`\n\nTidy this.`,
    ],
    [
      'code from a folder with a space',
      `In E:/my codex tools/src/a.ts, lines 3–5${EDITOR_PLACE_END}\n\`\`\`\nx\n\`\`\`\n\nTidy this.`,
    ],
    [
      'the place of a review comment',
      'Address my 2 comments on these changes, one by one:\n\npackages/codex/Dockerfile:12\n> + FROM node\nPin it.\n\nmy codex tools/Makefile:3-5 (removed)\n> - all:\nKeep it.',
    ],
  ])('leaves %s out', (_what, message) => expect(names(message)).toBe(false))

  it('is found in no time, however long one word is', () => {
    const long = `${'a-'.repeat(200_000)} Codex`
    const from = performance.now()
    expect(names(long)).toBe(true)
    expect(names(`${'[File: '.repeat(100_000)} Codex`)).toBe(true)
    expect(performance.now() - from).toBeLessThan(5_000)
  })

  it('is only the answers in a reply to a form', () => {
    const picked = (reply: string) => mentions(typedWords(formAnswers(reply)), 'Codex')
    expect(picked('Use Codex for the review?: No')).toBe(false)
    expect(picked('Who reviews it: Claude or Codex?: Claude\nWhen: Now')).toBe(false)
    expect(picked('Who reviews it?: Codex')).toBe(true)
    expect(picked('Name: atlas\nNotes: let Codex review it')).toBe(true)
  })

  it('goes on after what is quoted', () => {
    expect(names('```\nerror\n```\nLet Codex look at it.')).toBe(true)
    expect(names('> error\n\nLet Codex look at it.')).toBe(true)
    expect(names('See https://example.com/log, then ask Codex.')).toBe(true)
    expect(names('Read [File: a.md], then ask Codex [now].')).toBe(true)
    expect(names('Address my comment on these changes:\n\na.ts:3\n> + x\nAsk Codex.')).toBe(true)
    // The user's own sentence over a quote, not the app's line.
    expect(names('Ask Codex about a.ts:3\n> x')).toBe(true)
    // Not a fence: three marks around a word in a line.
    expect(names('```Codex``` should do it')).toBe(true)
  })
})
