import { describe, expect, it } from 'vitest'
import { PRODUCT_NAME } from '../../product'
import { fromText, originTag, removeText, setText } from './origin'

describe('where one of the agent’s own servers comes from', () => {
  it('tags a project’s shared server Project, and says it is the project’s, not every project’s', () => {
    expect(originTag('project', 'Claude Code')).toBe('Project')
    expect(setText('project', 'Claude Code')).toBe(`Set outside ${PRODUCT_NAME}.`)
    expect(fromText('project', 'Claude Code')).not.toContain('every project')
    expect(fromText('project', 'Claude Code')).toContain('Shared with the project')
    expect(removeText('project', 'docs', 'Claude Code')).toBe(
      'Remove docs from the project’s files? Everyone who opens the project loses it.',
    )
  })

  it('says a local one is yours, in this project only', () => {
    expect(originTag('local', 'Claude Code')).toBe('Just you here')
    expect(fromText('local', 'Claude Code')).toBe('Only for you, in this project.')
    expect(removeText('local', 'notes', 'Claude Code')).toBe(
      'Remove notes from your settings for this project?',
    )
  })

  it('keeps the agent’s own settings, for every project, for a user one and one it doesn’t place', () => {
    for (const origin of ['user', undefined] as const) {
      expect(originTag(origin, 'Codex')).toBe('Codex’s own')
      expect(setText(origin, 'Codex')).toBe('Set in Codex’s own settings.')
      expect(fromText(origin, 'Codex')).toBe('From Codex’s own settings, so every project gets it.')
      expect(removeText(origin, 'docs', 'Codex')).toContain('Every project loses it')
    }
  })

  it('names a plugin’s, a connector’s and an organization’s, which change where they came from', () => {
    expect(['plugin', 'connector', 'managed'].map((one) => originTag(one as never, 'X'))).toEqual([
      'Plugin',
      'Connector',
      'Your organization',
    ])
    expect(fromText('managed', 'X')).toBe('Set where it came from, so it’s changed there.')
  })
})
