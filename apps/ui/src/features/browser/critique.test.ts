import { describe, expect, it } from 'vitest'
import { critiqueParts, critiqueRequest, pageWidth, TASTE_SKILL } from './critique'

describe('Critique’s request', () => {
  it('names the bundled taste skill, the page and its width', () => {
    expect(critiqueRequest('http://127.0.0.1:5137/', 760)).toBe(
      `Critique this page with the ${TASTE_SKILL} skill. The picture shows http://127.0.0.1:5137/ at 760 px wide. Say what looks off, then fix it in the code.`,
    )
  })

  it('leaves out an address that isn’t a web page’s, and a width it doesn’t know', () => {
    expect(critiqueRequest('about:blank')).toBe(
      `Critique this page with the ${TASTE_SKILL} skill. Say what looks off, then fix it in the code.`,
    )
    expect(critiqueRequest('file:///C:/x.html', 400)).toContain(
      'The picture shows the page at 400 px wide.',
    )
  })

  it('takes only a plausible width from the page', () => {
    expect(pageWidth(760.4)).toBe(760)
    for (const odd of [0, -5, Infinity, NaN, 20_000, '760', null, { width: 760 }])
      expect(pageWidth(odd)).toBeUndefined()
  })

  it('goes into the box as the picture, then the request', () => {
    expect(critiqueParts('QUJD', 'https://example.test/', 1024)).toEqual([
      { image: { name: 'page.png', mime: 'image/png', data: 'QUJD' } },
      { text: ` ${critiqueRequest('https://example.test/', 1024)}` },
    ])
  })
})
