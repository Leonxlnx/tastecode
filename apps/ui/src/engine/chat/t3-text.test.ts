import { expect, it } from 'vitest'
import { withoutT3Marks } from './t3-text'

it('shows a prompt imported from T3 Code as it was typed', () => {
  expect(withoutT3Marks('update this ![image.png](t3-context://v1/image/image_1)')).toBe(
    'update this',
  )
  expect(
    withoutT3Marks('normal picker like ![a b.png](t3-context://v1/image/image_1) this bro'),
  ).toBe('normal picker like this bro')
  expect(withoutT3Marks('read [notes.md](t3-context://v1/file/file_1), then stop')).toBe(
    'read notes.md, then stop',
  )
  // Only a picture: the message is the picture.
  expect(withoutT3Marks('![image.png](t3-context://v1/image/image_1)')).toBe('')
})

it('leaves every other prompt as it is', () => {
  for (const text of ['  two spaces  ', '![shot](/tmp/shot.png)', 'what is t3-context://v1/ for?'])
    expect(withoutT3Marks(text)).toBe(text)
})
