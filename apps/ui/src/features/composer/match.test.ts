// @vitest-environment happy-dom
import type { ResourceItem } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { foldOf, BY_WHAT, pickRows, RECENT, restText, triggerAt } from './match'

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
  it('is a $ at a word’s start, and the name typed after it', () => {
    const node = textNode('make it $front')
    expect(triggerAt(node, node.length)).toMatchObject({ query: 'front', start: 8, end: 14 })
    expect(triggerAt(textNode('$'), 1)).toMatchObject({ query: '', start: 0, end: 1 })
    expect(triggerAt(textNode('see ($git'), 9)).toMatchObject({ query: 'git' })
  })

  it('is no @: that lists the project’s files', () => {
    expect(triggerAt(textNode('see @git'), 8)).toBeNull()
  })

  it('takes in the rest of the name the caret is inside', () => {
    const node = textNode('use $frontend-design now')
    expect(triggerAt(node, 9)).toMatchObject({ query: 'fron', start: 4, end: 20 })
  })

  it('is nothing inside a word, after a space, or in other text', () => {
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
    const behind = textNode('I paid 5 $')
    expect(triggerAt(behind, behind.length)).toBeNull()
    const named = textNode('as in step 5 $pd')
    expect(triggerAt(named, named.length)).toMatchObject({ query: 'pd' })
  })

  it('at its text’s start, follows a word only after a space', () => {
    const glued = textNode('$sk', 'word')
    expect(triggerAt(glued, 3)).toBeNull()
    const apart = textNode('$sk', 'word ')
    expect(triggerAt(apart, 3)).toMatchObject({ query: 'sk' })
  })
})

describe('the rows', () => {
  const skills = [
    item('$webapp-testing', { description: 'Drives the app in a browser' }),
    item('$frontend-design', { description: 'Pages that look made' }),
    item('$design-review'),
    item('$redesign'),
  ]
  const servers = [
    item('@github', {
      name: 'GitHub',
      description: 'Issues and code',
      tools: [
        { name: 'create_issue', token: '@github:create_issue', description: 'Opens an issue' },
        { name: 'search', token: '@github:search', description: '' },
      ],
    }),
    item('@linear', { off: 'Needs sign-in', fix: 'signIn' }),
    item('@design-board'),
  ]
  const rows = (typed: string, taken: string[] = [], lately: string[] = []) =>
    pickRows(skills, servers, typed, new Set(taken), lately).map((row) => [row.group, row.token])

  it('are the skills, then the servers, with those that can’t be used last', () => {
    expect(rows('')).toEqual([
      ['Skills', '$webapp-testing'],
      ['Skills', '$frontend-design'],
      ['Skills', '$design-review'],
      ['Skills', '$redesign'],
      ['MCP servers', '@github'],
      ['MCP servers', '@design-board'],
      ['MCP servers', '@linear'],
    ])
  })

  it('start with the three used last that are there and can be used, each listed once', () => {
    const lately = ['@linear', '@github', '$gone', '$redesign', '$design-review', '@design-board']
    expect(rows('', [], lately)).toEqual([
      [RECENT, '@github'],
      [RECENT, '$redesign'],
      [RECENT, '$design-review'],
      ['Skills', '$webapp-testing'],
      ['Skills', '$frontend-design'],
      ['MCP servers', '@design-board'],
      ['MCP servers', '@linear'],
    ])
    // A handful in all needs no other order.
    expect(
      pickRows(skills, [], '', new Set(), ['$redesign']).every((row) => row.group === 'Skills'),
    ).toBe(true)
  })

  it('are folded where many skills would hide the servers under them', () => {
    const many = (count: number) => Array.from({ length: count }, (_, at) => item(`$skill-${at}`))
    const fold = (own: ResourceItem[], its: ResourceItem[], lately: string[] = []) =>
      foldOf(pickRows(own, its, '', new Set(), lately))
    expect(fold(many(14), servers)).toEqual({ at: 4, count: 10 })
    expect(fold(many(14), servers, ['$skill-9', '@github'])).toEqual({ at: 5, count: 10 })
    // One more would be as well that row itself, and nothing is hidden by a last group.
    expect(fold(many(5), servers)).toBeNull()
    expect(fold(many(14), [])).toBeNull()
    // The line that says how to get at the servers would be.
    expect(
      foldOf(pickRows(many(14), [], '', new Set()), 'Pick a project to use its MCP servers'),
    ).toEqual({ at: 4, count: 10 })
  })

  it('narrow over all groups, the best match first, and its group with it', () => {
    expect(rows('design')).toEqual([
      ['Skills', '$design-review'],
      ['Skills', '$frontend-design'],
      ['Skills', '$redesign'],
      ['MCP servers', '@design-board'],
    ])
    expect(rows('GitH')[0]).toEqual(['MCP servers', '@github'])
  })

  it('bring a server’s tools along once more than a letter is typed', () => {
    expect(rows('create')).toEqual([['Tools', '@github:create_issue']])
    expect(rows('github')).toEqual([
      ['MCP servers', '@github'],
      ['Tools', '@github:create_issue'],
      ['Tools', '@github:search'],
    ])
    // One letter would bring every tool there is.
    expect(rows('s').some(([group]) => group === 'Tools')).toBe(false)
  })

  it('take two letters only from where a word begins', () => {
    const split = item('$pdf', { description: 'Merge and split files' })
    const tools = [
      item('@web', { tools: [{ name: 'click', token: '@web:click', description: '' }] }),
      item('@linear'),
    ]
    const found = (typed: string) =>
      pickRows([split], tools, typed, new Set()).map((row) => row.token)
    expect(found('li')).toEqual(['@linear'])
    expect(found('lic')).toEqual(['@web:click'])
    expect(found('spl')).toEqual(['$pdf'])
  })

  it('keep what only a description says for the end', () => {
    expect(rows('made')).toEqual([[BY_WHAT, '$frontend-design']])
  })

  it('leave out what’s already in the message, and the same one listed twice', () => {
    const twice = [...skills, item('$redesign', { scope: 'Project' })]
    expect(pickRows(twice, [], '', new Set(['$frontend-design'])).map((row) => row.token)).toEqual([
      '$webapp-testing',
      '$design-review',
      '$redesign',
    ])
  })

  it('say where one comes from only when that tells two apart', () => {
    const both = [item('$pdf', { scope: 'Project' }), item('$my-pdf', { name: 'pdf' }), skills[3]!]
    expect(pickRows(both, [], '', new Set()).map((row) => row.where)).toEqual([
      'Project',
      'Personal',
      undefined,
    ])
    expect(
      pickRows([], servers, 'search', new Set()).find((row) => row.kind === 'tool')?.where,
    ).toBe('GitHub')
  })
})

describe('the line under the rows', () => {
  const list = (over: object = {}) => ({
    cwd: 'E:/p',
    agent: 'codex',
    kind: 'skills' as const,
    items: [],
    ...over,
  })
  it('says what is still missing from them, and why', () => {
    expect(restText('', 'E:/p', null, null, 0)).toBe('Looking for skills and MCP servers…')
    expect(restText('', 'E:/p', list(), list({ loading: true }), 3)).toBe(
      'Looking for MCP servers…',
    )
    expect(restText('', null, null, null, 0)).toBe('Looking for skills…')
    expect(restText('', null, list(), null, 2)).toBe('Pick a project to use its MCP servers')
    expect(restText('', 'E:/p', list({ failed: true }), list(), 0)).toBe(
      'The skills couldn’t be read',
    )
    expect(restText('', 'E:/p', list(), list({ failed: true }), 2)).toBe(
      'The MCP servers couldn’t be read',
    )
    expect(restText('lin', 'E:/p', list(), list(), 0)).toBe('No skill or MCP server by that name')
    expect(restText('', 'E:/p', list(), list(), 0)).toBe('')
  })
})
