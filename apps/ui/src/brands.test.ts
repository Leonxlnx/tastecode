import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { brandOnDark, connectionMark, letterOf, markOf } from './brands'
import { AGENT_MARK_IDS } from './engine/lib/provider-presentation'
import { logoLook, toneOf } from './logo-tones'

const FOLDER = path.join(import.meta.dirname, 'assets/brands')
const files = readdirSync(FOLDER).filter((file) => file.endsWith('.svg'))
const notes = readFileSync(path.join(FOLDER, 'NOTES.md'), 'utf8')

describe('the companies’ marks', () => {
  it.each(files)('%s is a clean square picture whose source is written down', (file) => {
    const text = readFileSync(path.join(FOLDER, file), 'utf8')
    const box = /^<svg [^>]*viewBox="([^"]+)"/.exec(text)?.[1]?.split(' ').map(Number)
    expect(box?.[2]).toBe(box?.[3])
    // Nothing that runs, that asks another place for something, or that needs a font.
    expect(text).not.toMatch(/<script|<foreignObject|<image|<text|\son\w+=|currentColor/i)
    expect(text).not.toMatch(/(?:href|url\()\s*=?\s*["'(]?\s*(?:https?:|\/\/|data:)/i)
    expect(notes).toContain(`\`${file}\``)
  })

  it.each(AGENT_MARK_IDS)('has the picture of the agent %s', (id) => {
    expect(markOf(id)).toBeDefined()
  })

  it('draws a coloured mark as it is, and a one-colour one in the ink of the ground', () => {
    expect(toneOf(markOf('chrome'))).toBe('brand')
    expect(toneOf(markOf('github'))).toBe('ink')
    expect(toneOf(markOf('opencode'))).toBe('opencode')
    expect(markOf('nobody-knows-it')).toBeUndefined()
  })

  it('takes the one made for a dark ground where there is one', () => {
    expect(brandOnDark(markOf('kimi')!)).toContain('kimi.dark')
    expect(logoLook(markOf('kimi')!).style).toHaveProperty('--mark-dark')
    expect(logoLook(markOf('chrome')!).style).not.toHaveProperty('--mark-dark')
    // Never as a mask: the page is a file, and a mask from another file is not drawn.
    expect(logoLook(markOf('chrome')!).style).not.toHaveProperty('maskImage')
  })

  it('says a name without a mark in its first letter', () => {
    expect(decodeURIComponent(letterOf('my tools'))).toContain('>M</text>')
    expect(decodeURIComponent(letterOf('  <b>'))).toContain('>B</text>')
    expect(decodeURIComponent(letterOf('…'))).toContain('>?</text>')
    expect(connectionMark({ name: 'notion' })).toBe(markOf('notion'))
    expect(connectionMark({ name: 'notion', address: 'https://example.org' })).toBe(
      letterOf('notion'),
    )
  })
})
