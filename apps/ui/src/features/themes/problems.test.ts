import { readTheme } from '@harness/themes'
import { describe, expect, it } from 'vitest'
import { problemSentence } from './problems'

const said = (source: string, programs: Record<string, string> = {}) => {
  const theme = readTheme({ id: 'rain', file: 'theme.json', source, programs, pictures: [] }, '1')
  return problemSentence(theme.name ? theme : { name: 'Rain' }, theme.problems)
}
const rain = { name: 'Rain', look: 'dark', base: '#101418', text: '#dfe6ee', accent: '#79b8ff' }

describe('what a gallery says about a file with a mistake', () => {
  it('is nothing for a theme that is right, or whose colour was only moved', () => {
    expect(said(JSON.stringify(rain))).toBeUndefined()
    expect(said(JSON.stringify({ ...rain, text: '#30343a' }))).toBeUndefined()
  })

  it('is one sentence with the theme, the place and the reason', () => {
    const line = said(JSON.stringify({ ...rain, accent: 'bluish' }))
    expect(line?.file).toBe('theme.json')
    expect(line?.text).toBe(
      '“Rain” has a mistake: “bluish” is not a colour (accent in theme.json).',
    )
  })

  it('names the line of a file that cannot be read, without the words of its reader', () => {
    const line = said('{\n  "name": "Rain",\n  "look" "dark"\n}')
    expect(line?.text).toMatch(/^“Rain” cannot be read: .+ \(line 3 of theme\.json\)\.$/)
    expect(line?.text).not.toMatch(/JSON|position|column/)
  })

  it('says it in its own words where the reader names no line', () => {
    expect(said('{"name": rain}')?.text).toMatch(/^“[^“”]+” cannot be read: [^“”"]+\.$/)
    expect(said('{"name": rain}')?.text).not.toMatch(/JSON|token/)
    expect(said('{"name": "Rain"')?.text).not.toMatch(/JSON|token/)
  })

  it('counts the rest', () => {
    const line = said(JSON.stringify({ ...rain, accent: 'bluish', base: 'dark-ish' }))
    expect(line?.text).toMatch(/ And 1 more\.$/)
  })
})
