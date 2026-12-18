// @vitest-environment happy-dom
import type { ResourceItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { noneText, ranked, textBeside, tokensIn, triggerAt } from './match'

/** A piece of the box's text, after another piece if given. */
function textNode(data: string, before?: string) {
  const box = document.createElement('div')
  if (before !== undefined) box.append(document.createTextNode(before))
  const node = document.createTextNode(data)
  box.append(node)
  return node
}

const item = (token: string, extra: Partial<ResourceItem> = {}): ResourceItem => ({
  id: token,
  name: token.slice(1),
  token,
  description: '',
  scope: 'Personal',
  ...extra,
})

describe('the trigger at the caret', () => {
  it('is a $ or @ at a word’s start, and the name typed after it', () => {
    const node = textNode('make it $front')
    expect(triggerAt(node, node.length)).toMatchObject({
      marker: '$',
      query: 'front',
      start: 8,
      end: 14,
    })
    expect(triggerAt(textNode('@'), 1)).toMatchObject({ marker: '@', query: '', start: 0, end: 1 })
    expect(triggerAt(textNode('see (@git'), 9)).toMatchObject({ marker: '@', query: 'git' })
  })

  it('takes in the rest of the name the caret is inside', () => {
    const node = textNode('use $frontend-design now')
    expect(triggerAt(node, 9)).toMatchObject({ query: 'fron', start: 4, end: 20 })
  })

  it('is nothing inside a word, after a space, or in other text', () => {
    const mail = textNode('admin@example.com')
    expect(triggerAt(mail, mail.length)).toBeNull()
    const price = textNode('costs 5$')
    expect(triggerAt(price, price.length)).toBeNull()
    const spaced = textNode('$skill and')
    expect(triggerAt(spaced, spaced.length)).toBeNull()
    expect(triggerAt(document.createElement('div'), 0)).toBeNull()
  })

  it('is nothing for a price or an amount, so Enter sends it', () => {
    const price = textNode('costs $5 and $10')
    expect(triggerAt(price, price.length)).toBeNull()
    expect(triggerAt(price, 8)).toBeNull()
    const scale = textNode('use the @2x picture')
    expect(triggerAt(scale, 11)).toBeNull()
    const alone = textNode('$')
    expect(triggerAt(alone, 1)).toMatchObject({ marker: '$', query: '' })
  })

  it('at its text’s start, follows a word only after a space', () => {
    const glued = textNode('$sk', 'word')
    expect(triggerAt(glued, 3)).toBeNull()
    const apart = textNode('$sk', 'word ')
    expect(triggerAt(apart, 3)).toMatchObject({ marker: '$', query: 'sk' })
  })
})

describe('the tokens already in the message', () => {
  it('are read around the one being typed, wherever the same marker is', () => {
    const box = document.createElement('div')
    const node = document.createTextNode('$motion-design for the hero, and $mo')
    box.append(node)
    const trigger = triggerAt(node, node.length)!
    expect(textBeside(box, trigger)).toBe('$motion-design for the hero, and  ')
    expect([...tokensIn(textBeside(box, trigger))]).toEqual(['$motion-design'])
  })

  it('are each $name and @server at a word’s start', () => {
    expect([...tokensIn('use $frontend-design with @github, not me@home.com or 5$')]).toEqual([
      '$frontend-design',
      '@github',
    ])
  })
})

describe('what matches, best first', () => {
  const items = [
    item('$webapp-testing', { description: 'Drives the app in a browser' }),
    item('$frontend-design'),
    item('$design-review'),
    item('$redesign'),
    item('@github', { name: 'GitHub' }),
  ]

  it('lists everything in its order with nothing typed', () => {
    expect(ranked(items, '', new Set()).map((one) => one.token)).toEqual(
      items.map((one) => one.token),
    )
  })

  it('puts the name’s start first, then a word’s start, then anywhere, then what it does', () => {
    expect(ranked(items, 'design', new Set()).map((one) => one.token)).toEqual([
      '$design-review',
      '$frontend-design',
      '$redesign',
    ])
    expect(ranked(items, 'browser', new Set()).map((one) => one.token)).toEqual(['$webapp-testing'])
  })

  it('finds a server by its shown name too', () => {
    expect(ranked(items, 'GitH', new Set()).map((one) => one.token)).toEqual(['@github'])
  })

  it('leaves out what’s already in the message, and the same one listed twice', () => {
    const twice = [...items, item('$redesign', { scope: 'Project' })]
    expect(ranked(twice, '', new Set(['$frontend-design'])).map((one) => one.token)).toEqual([
      '$webapp-testing',
      '$design-review',
      '$redesign',
      '@github',
    ])
  })
})

describe('what the sheet says with nothing to list', () => {
  const list = (over: object = {}) => ({
    cwd: 'E:/p',
    agent: 'codex',
    kind: 'skills' as const,
    items: [],
    ...over,
  })
  it('says why, in order', () => {
    expect(noneText('@', '', null, null)).toBe('Pick a project to see its MCP servers')
    // The skills that come with the app need no folder.
    expect(noneText('$', '', null, null)).toBe('Looking for skills…')
    expect(noneText('$', '', 'E:/p', null)).toBe('Looking for skills…')
    expect(noneText('@', '', 'E:/p', list({ loading: true }))).toBe('Looking for MCP servers…')
    expect(noneText('$', '', 'E:/p', list({ failed: true }))).toBe('Couldn’t read the skills')
    expect(noneText('@', 'lin', 'E:/p', list())).toBe('No MCP server by that name')
    expect(noneText('$', '', 'E:/p', list())).toBe('No skills for this project yet')
  })
})
