import type { McpServer, Skill } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import {
  PICKED_NOTE_CLOSE,
  PICKED_NOTE_OPEN,
  pickedNames,
  pickedNote,
  pickedServer,
  pickedSkill,
  withoutPickedNote,
} from './picked.js'

const names = (text: string) => pickedNames(text).map((one) => `${one.marker}${one.name}`)
const server = (id: string, more: Partial<McpServer> = {}): McpServer => ({
  id,
  scope: 'global',
  enabled: true,
  tools: [],
  resources: [],
  resourceTemplates: [],
  ...more,
})
const tool = (name: string) => ({ name, inputSchema: {} })

describe('pickedNames', () => {
  it('finds skills, servers and names in quotes', () => {
    expect(names('Use $pdf and @linear, then ($release-notes) @"claude.ai Google Drive"')).toEqual([
      '$pdf',
      '@linear',
      '$release-notes',
      '@claude.ai Google Drive',
    ])
  })

  it('leaves prices, paths, addresses and files alone', () => {
    expect(names('$10 a month, $HOME/bin, a@b.com, @src/index.ts @a\\b')).toEqual([])
  })

  it('names each once', () => {
    expect(names('$pdf then $pdf')).toEqual(['$pdf'])
  })

  it('reads a long paste in no time', () => {
    const log = '$ @ '.repeat(100_000)
    const began = performance.now()
    expect(pickedNames(log)).toEqual([])
    expect(performance.now() - began).toBeLessThan(1_000)
  })
})

describe('what a picked name is', () => {
  const as = (name: string) => ({ marker: '@' as const, name })

  it('takes the punctuation of a sentence off', () => {
    expect(pickedServer(as('linear.'), [server('linear')])).toMatchObject({ server: 'linear' })
  })

  it("knows a server's tool, also of an id with a colon in it", () => {
    const servers = [
      server('plugin:docs'),
      server('plugin:docs:search', { tools: [tool('find')] }),
      server('github', { tools: [tool('create_issue')] }),
    ]
    expect(pickedServer(as('github:create_issue'), servers)).toMatchObject({
      server: 'github',
      tool: 'create_issue',
    })
    expect(pickedServer(as('plugin:docs:search'), servers)).toEqual({
      as: as('plugin:docs:search'),
      server: 'plugin:docs:search',
    })
    expect(pickedServer(as('plugin:docs:search:find'), servers)).toMatchObject({
      server: 'plugin:docs:search',
      tool: 'find',
    })
    expect(pickedServer(as('github:nothing'), servers)).toBeUndefined()
  })

  it('takes none that is switched off', () => {
    const skill: Skill = {
      id: 'x',
      name: 'pdf',
      description: '',
      source: { type: 'folder', path: '/skills/pdf' },
      scope: 'user',
      enabled: false,
      dependencyErrors: [],
    }
    expect(pickedSkill({ marker: '$', name: 'pdf' }, [skill])).toBeUndefined()
    expect(pickedSkill({ marker: '$', name: 'pdf' }, [{ ...skill, enabled: true }])?.id).toBe('x')
    expect(pickedServer(as('linear'), [server('linear', { enabled: false })])).toBeUndefined()
  })
})

describe('pickedNote', () => {
  it('says how each one is used, and why one cannot be used now', () => {
    const note = pickedNote([
      { as: { marker: '$', name: 'pdf' }, skill: 'pdf', file: '/skills/pdf/SKILL.md' },
      pickedServer({ marker: '@', name: 'Google Drive' }, [
        server('Google Drive', { auth: { status: 'sign_in_required', method: 'oauth' } }),
      ])!,
    ])
    expect(note).toContain(
      '- $pdf: the skill "pdf". Load it with your skill tool; without one, read /skills/pdf/SKILL.md in full and follow it.',
    )
    expect(note).toContain('- @"Google Drive": the MCP server "Google Drive". Use its tools.')
    expect(note).toContain('it waits for a sign-in')
  })

  it('comes off again, and only as it was written', () => {
    const note = pickedNote([{ as: { marker: '$', name: 'pdf' }, skill: 'pdf' }])
    expect(note.startsWith(PICKED_NOTE_OPEN) && note.endsWith(PICKED_NOTE_CLOSE)).toBe(true)
    expect(withoutPickedNote(`Use $pdf${note}`)).toBe('Use $pdf')
    expect(withoutPickedNote('What is <tastecode_picked>?')).toBe('What is <tastecode_picked>?')
    expect(pickedNote([])).toBe('')
  })
})
