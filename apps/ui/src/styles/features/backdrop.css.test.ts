import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// jsdom lays nothing out, so this reads the rules; the looks were measured in a browser.
const css = (name: string) =>
  readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), name), 'utf8')
const share = (rule: RegExpMatchArray | null) => Number(rule?.[1])

describe('a chat over a picture of its person', () => {
  const real = share(
    css('backdrop.css').match(
      /\[data-backdrop='app'\][^{]*\.yl-msg__bubble \{\s*background: color-mix\(in srgb, var\(--nd-text\) (\d+)%, transparent\);/,
    ),
  )

  it('keeps what the person wrote on a plate that can be seen, whatever grey the picture has', () => {
    expect(real).toBeGreaterThanOrEqual(8)
  })

  it('has the same plate in the preview in Settings', () => {
    const mini = share(
      css('looks.css').match(
        /\[data-pictured\] \.f-mini__asked \{\s*background: color-mix\(in srgb, var\(--m-text\) (\d+)%, transparent\);/,
      ),
    )
    expect(mini).toBe(real)
  })
})
