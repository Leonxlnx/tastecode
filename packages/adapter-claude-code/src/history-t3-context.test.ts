import { expect, it } from 'vitest'
import type { Item } from '@harness/contracts'
import { historyItems, withoutT3Context } from './history-items.js'

// As T3 Code saves a prompt with a picture and a file, with the names and ids changed.
const saved = `sure bro [Image: image.png; ref=image_1] and [File: notes.zip; ref=file_1]

<t3_context version="1">
<context kind="image" id="image_1">
name: image.png
mimeType: image/png
</context>
<context kind="file" id="file_1">
name: notes.zip
</context>
</t3_context>

[Attached image "image.png" is saved at: /tmp/t3/attachments/one.png]

[Attached file "notes.zip" is saved at: /tmp/t3/attachments/two.zip]`

it('shows a prompt from T3 Code as it was typed, with its picture and its file', () => {
  expect(withoutT3Context(saved)).toEqual({
    text: 'sure bro and',
    files: ['/tmp/t3/attachments/two.zip'],
  })
  const [item] = historyItems(
    {
      type: 'user',
      uuid: 'u',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: saved },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        ],
      },
    } as unknown as Parameters<typeof historyItems>[0],
    't',
    1,
    new Map<string, Item>(),
  )
  expect(item).toMatchObject({
    role: 'user',
    text: 'sure bro and',
    attachments: ['data:image/png;base64,AAAA', '/tmp/t3/attachments/two.zip'],
  })
})

it('leaves a prompt that only writes about that text alone', () => {
  const about = 'What does <t3_context version="1"> do? See [Image: a.png; ref=image_9].'
  expect(withoutT3Context(about)).toEqual({ text: about, files: [] })
  const quoted = '<t3_context version="1">x</t3_context>\nWhy is this in my prompt?'
  expect(withoutT3Context(quoted)).toEqual({ text: quoted, files: [] })
})

it('is quick with a prompt that holds a long run of blanks', () => {
  const pasted = `before${' '.repeat(100_000)}after`
  const from = performance.now()
  expect(withoutT3Context(pasted)).toEqual({ text: pasted, files: [] })
  expect(performance.now() - from).toBeLessThan(2_000)
})
