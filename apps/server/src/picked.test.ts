import type { McpServer, Skill } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import {
  PICKED_NOTE_CLOSE,
  PICKED_NOTE_OPEN,
  namesRunAsCommand,
  pickedCommand,
  pickedNames,
  pickedNote,
  pickedServer,
  pickedSkill,
  readAsSkillName,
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
    expect(names('$10.50, $5k, ($2.5M) or $1bn: $10-15.')).toEqual([])
  })

  it('finds a name that begins with a digit', () => {
    expect(names('Use $3d-web-experience, $2d-games. Or $"3d scenes" and @1password')).toEqual([
      '$3d-web-experience',
      '$2d-games.',
      '$3d scenes',
      '@1password',
    ])
    expect(names('$3d')).toEqual(['$3d'])
  })

  it('leaves a file alone whose path begins like a name', () => {
    expect(
      names('open @playwright-report/index.html, @linear.app/x and @docs:a\\b with @linear-'),
    ).toEqual(['@linear-'])
  })

  it('leaves code alone, where $pdf is a variable', () => {
    const code = [
      'function bill(array $rows, $pdf) {',
      '  $pdf = new FPDF();',
      '  foreach ($rows as $row) $pdf->Cell(40, 10, $row);',
      '  log($pdf, $rows);',
      '  $pdf->Output();',
      '  return $pdf;',
      '}',
    ].join('\n')
    const known = (text: string) => names(text).filter((name) => !name.startsWith('$row'))
    expect(known(code)).toEqual([])
    // What is asked around it is still the person's.
    expect(known(`Use $pdf to explain this:\n${code}\nThen ask @linear`)).toEqual([
      '$pdf',
      '@linear',
    ])
    expect(names('Why is this empty?\n```\necho $pdf @linear\n```\nAsk @docs')).toEqual(['@docs'])
    expect(names('Is `echo $pdf` right, $pdf?')).toEqual(['$pdf'])
    expect(names('```\necho $pdf')).toEqual([])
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

describe('which names an agent gets as its own skills by itself', () => {
  const skills = (text: string) => pickedNames(text).filter((one) => one.marker === '$')

  it('are those of plain letters for one that reads them', () => {
    const read = (text: string) => skills(text).map(readAsSkillName)
    expect(read('$pdf, $docs:lint and $release-notes.')).toEqual([true, true, true])
    expect(read('$"my skill" $größer $v1.2')).toEqual([false, false, false])
  })

  it('are words by themselves for an adapter that runs one as a command', () => {
    const run = (text: string) => namesRunAsCommand(text, skills(text)).map((one) => one.name)
    expect(run('Use $review and then $docs on this')).toEqual(['review', 'docs'])
    expect(run('Check it with $review. Or ($docs), $"my skill"')).toEqual([])
    expect(run('/goal ship it with $review')).toEqual([])
    expect(run('/usr/bin fails, see $review')).toEqual(['review'])
  })

  it('stand for a command that is a skill, also at the end of a sentence', () => {
    const commands = [
      { name: 'compact', description: '' },
      { name: 'review', description: '', kind: 'skill' as const, aliases: ['check'] },
    ]
    const named = (text: string) => pickedCommand(skills(text)[0]!, commands)?.name
    expect(named('Look at it with $review.')).toBe('review')
    expect(named('$check it')).toBe('review')
    expect(named('$compact')).toBeUndefined()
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
