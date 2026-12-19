import { describe, expect, it } from 'vitest'
import claudeLogo from './assets/providers/claude-mono.png'
import grokLogo from './assets/providers/grok.png'
import openaiLogo from './assets/providers/openai.png'
import { toneOf } from './logo-tones'

describe('agent mark tones', () => {
  it('gives each bundled mark its own tone', () => {
    expect([claudeLogo, openaiLogo, grokLogo].map(toneOf)).toEqual(['anthropic', 'openai', 'grok'])
  })

  it('leaves a mark the app does not bundle in the text colour', () => {
    expect(toneOf('data:image/png;base64,AAAA')).toBeUndefined()
    expect(toneOf(undefined)).toBeUndefined()
    expect(toneOf('')).toBeUndefined()
  })
})
