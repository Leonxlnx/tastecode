// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { isLongPrompt, promptLines } from './items'

describe('a long prompt folds', () => {
  it('folds past 18 lines or 1,400 characters, read from the text alone', () => {
    expect(isLongPrompt('Fix the sidebar.')).toBe(false)
    expect(isLongPrompt(Array.from({ length: 18 }, (_, i) => `line ${i}`).join('\n'))).toBe(false)
    expect(isLongPrompt(Array.from({ length: 19 }, (_, i) => `line ${i}`).join('\n'))).toBe(true)
    expect(isLongPrompt('a'.repeat(1400))).toBe(false)
    expect(isLongPrompt('a'.repeat(1401))).toBe(true)
  })
})

describe("a prompt's list lines", () => {
  it('hang their marker only where the prompt has list lines', () => {
    expect(promptLines('Just one line.')).toBe('Just one line.')
    const lines = promptLines('Goal\n• one\n2. two\n\nend') as { props: { className: string } }[]
    expect(lines.map((line) => line.props.className)).toEqual([
      'yl-msg__line',
      'yl-msg__li',
      'yl-msg__li',
      'yl-msg__line',
      'yl-msg__line',
    ])
  })
})
