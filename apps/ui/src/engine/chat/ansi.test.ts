import { describe, expect, it } from 'vitest'
import { plainOutput } from './ansi'

const ESC = '\u001b'

describe('plainOutput', () => {
  it('leaves plain text as it is, tabs and all', () => {
    const text = 'a\tb\n  c – ä 漢 😀\n'
    expect(plainOutput(text)).toBe(text)
  })

  it('takes colours, links, titles and cursor moves out', () => {
    expect(plainOutput(`${ESC}[32m✓${ESC}[0m built in ${ESC}[1;38;5;12m1.2s${ESC}[39;22m`)).toBe(
      '✓ built in 1.2s',
    )
    expect(plainOutput(`${ESC}]0;npm test\u0007ok`)).toBe('ok')
    expect(plainOutput(`${ESC}]8;;https://a.dev${ESC}\\a.dev${ESC}]8;;${ESC}\\`)).toBe('a.dev')
    expect(plainOutput(`${ESC}[?25l${ESC}[2J${ESC}[HOne${ESC}(B${ESC}[?25h`)).toBe('One')
  })

  it('keeps all of a text whose quotes were read as Windows characters', () => {
    // UTF-8 without a mark, read as windows-1252 (Windows PowerShell's Get-Content).
    const read = (text: string) =>
      new TextDecoder('windows-1252').decode(new TextEncoder().encode(text))
    const text = read('He said “hello” to all.\nLine 3\nERROR: build failed')
    expect(text).toContain('\u009d')
    expect(plainOutput(text)).toBe(text.replaceAll('\u009d', ''))
    expect(plainOutput('a \u009b1m b\nc')).toBe('a 1m b\nc')
  })

  it('takes no line with it when a code never ends', () => {
    expect(plainOutput(`one\n${ESC}]0;npm te\nERROR: build failed`)).toBe(
      'one\n\nERROR: build failed',
    )
    // A bell further down is not its end.
    expect(plainOutput(`${ESC}]0;npm te\r\nERROR\u0007 failed`)).toBe('\nERROR failed')
    expect(plainOutput(`${ESC}Pq#0\nERROR: build failed`)).toBe('\nERROR: build failed')
    // A picture drawn over several lines is one code.
    expect(plainOutput(`a${ESC}Pq#0\n#1~~\n${ESC}\\b`)).toBe('ab')
  })

  it('shows a line written over as it last stood', () => {
    expect(plainOutput('10%\r55%\r100%\nDone')).toBe('100%\nDone')
    // A shorter text leaves the end of the longer one, as the terminal shows it.
    expect(plainOutput('Downloading\rDone')).toBe('Doneloading')
    expect(plainOutput(`Downloading\r${ESC}[KDone`)).toBe('Done')
    expect(plainOutput(`Downloading\r${ESC}[2KDone`)).toBe('Done')
    expect(plainOutput(`Downloading${ESC}[2K${ESC}[1GDone`)).toBe('Done')
    // The return after which nothing came yet clears nothing.
    expect(plainOutput('55%\r')).toBe('55%')
    expect(plainOutput('|\b/\b-\b ok')).toBe(' ok')
  })

  it('keeps the line ends of Windows as line ends', () => {
    expect(plainOutput('one\r\ntwo\r\r\nthree')).toBe('one\ntwo\nthree')
  })
})
