import { expect, it } from 'vitest'
import { replyText } from './visuals'
import { CORE, MORE_KINDS } from '../../../ui/src/chat/visualSpec'

const drawing = (data: unknown) => '```visual\n' + JSON.stringify(data) + '\n```'
const choices = drawing({
  type: 'options',
  title: 'What next?',
  items: [{ title: 'Back up', detail: 'Save a copy' }, ['Review', 'Check it']],
})
const parsed = (source: string) => JSON.parse(replyText(source, false).split('\n')[1]!)

it('keeps normalized rows, spoken lines and the desktop copy together', () => {
  expect(parsed(choices)).toMatchObject({
    type: 'choices',
    items: [
      ['Back up', 'Save a copy'],
      ['Review', 'Check it'],
    ],
    lines: ['Back up: Save a copy', 'Review: Check it'],
    markdown: '**What next?**\n\n1. Back up: Save a copy\n2. Review: Check it',
  })
})
it('keeps finished drawings and hides only the unfinished one', () => {
  const half = 'Here it is.\n\n' + choices.slice(0, 60)
  expect(replyText(half, true)).toBe('Here it is.\n\n' + '```visual\n…\n```')
  expect(replyText(half, false)).toBe(half)
  expect(replyText(choices + '\n\n~~~visual\n{', true)).toBe(
    replyText(choices, false) + '\n\n' + '```visual\n…\n```',
  )
  expect(replyText(choices, true)).toBe(replyText(choices, false))
})
it('keeps malformed, unsupported and unrelated code as written', () => {
  for (const text of [
    'A visual check.\n\n```ts\nconst visual = 1\n```',
    drawing({ type: 'unknown' }),
    '```visual\n{\n```',
    drawing({ type: 'choices', items: null }),
  ]) {
    expect(replyText(text, true)).toBe(text)
    expect(replyText(text, false)).toBe(text)
  }
})
it('uses the desktop field limits, hint and one-line labels', () => {
  expect(
    parsed(
      drawing({
        type: 'form',
        items: [['A\n  B', 'Hint', ['', 1, 2, 3, 4, 5, 6, 7]], null, ['C', ['x']]],
      }),
    ).fields,
  ).toEqual([
    { label: 'A B', hint: 'Hint', options: ['1', '2', '3', '4', '5', '6'] },
    { label: 'C', hint: '', options: ['x'] },
  ])
})
it('supports every desktop kind and large numbers', () => {
  for (const type of [...CORE, ...MORE_KINDS]) {
    const value = parsed(
      drawing({
        type,
        items: [['A', 1284000]],
        cols: ['A'],
        rows: [[1]],
        value: 1,
        actors: ['A'],
        series: [['a', [1]]],
        text: 'ok',
      }),
    )
    expect(value.type).toBe(type)
    if (type === 'stats')
      expect(value.lines[0]).toContain(
        new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(
          1284000,
        ),
      )
  }
})

it('keeps large and hostile labels inside a single data line', () => {
  const title = '<script>alert(1)</script>\n```\n\u202e👩‍🔬'
  const body = drawing({
    type: 'bars',
    title,
    items: Array.from({ length: 200 }, (_, i) => ['x'.repeat(1000), i]),
  })
  expect(replyText(body.slice(0, -4), true)).toBe('```visual\n…\n```')
  expect(replyText(body, false).split('\n')).toHaveLength(3)
  expect(parsed(body).title).toBe(title)
})
