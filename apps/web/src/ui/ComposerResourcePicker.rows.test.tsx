// @vitest-environment happy-dom
import { createElement, createRef, type ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TestTransport } from '../../../ui/src/engine/lib/test-transport.js'
import { ComposerResourcePicker, type ComposerResource } from './ComposerResourcePicker.js'
import type { ComposerResourcePickerHandle, ComposerResourceTrigger } from './composer-resource.js'

// Each skill row draws one skill icon, so its renders count the rows drawn.
const rows = vi.hoisted(() => ({ drawn: 0 }))
vi.mock('./chip-icons.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chip-icons.js')>()
  const CountedSkillIcon = (props: ComponentProps<typeof actual.SKILL_ICON>) => {
    rows.drawn += 1
    return createElement(actual.SKILL_ICON, props)
  }
  return { ...actual, SKILL_ICON: CountedSkillIcon }
})

afterEach(() => {
  cleanup()
  rows.drawn = 0
})

const SKILLS = Array.from({ length: 200 }, (_, index) => ({
  id: `/skills/skill-${index}/SKILL.md`,
  name: `skill-${index}`,
  description: `Skill number ${index}`,
  source: { type: 'folder', path: `/skills/skill-${index}` },
  scope: 'user',
  enabled: true,
  dependencyErrors: [],
}))

function skillTransport() {
  return new TestTransport(async (method) => {
    if (method === 'skills.list') {
      return {
        capabilities: { inventory: true, configure: false, install: false },
        skills: SKILLS,
        errors: [],
      }
    }
    throw new Error(`Unexpected request: ${method}`)
  })
}

it('redraws only the rows whose selection changed while moving through the menu', async () => {
  const onSelect = vi.fn<(resource: ComposerResource) => void>()
  const pickerRef = createRef<ComposerResourcePickerHandle>()
  const transport = skillTransport()
  const picker = (trigger: ComposerResourceTrigger, select = onSelect) => (
    <ComposerResourcePicker
      ref={pickerRef}
      transport={transport}
      provider="codex"
      projectPath="/work/project"
      trigger={trigger}
      selectedTokens={new Set()}
      onSelect={select}
    />
  )
  const view = render(picker({ marker: '$', query: 'skill', start: 0, end: 6 }))
  await screen.findByRole('option', { name: /skill-199/ })
  expect(screen.getAllByRole('option')).toHaveLength(200)

  rows.drawn = 0
  act(() => {
    pickerRef.current?.move(1)
  })
  expect(screen.getAllByRole('option')[1]!.getAttribute('aria-selected')).toBe('true')
  expect(screen.getAllByRole('option')[0]!.getAttribute('aria-selected')).toBe('false')
  expect(rows.drawn).toBe(2)

  // The composer renders again with the same query and a new callback.
  rows.drawn = 0
  const later = vi.fn<(resource: ComposerResource) => void>()
  view.rerender(picker({ marker: '$', query: 'skill', start: 0, end: 6 }, later))
  expect(rows.drawn).toBe(0)
  expect(pickerRef.current?.selectActive('Tab')).toBe('selected')
  expect(later).toHaveBeenCalledWith(
    expect.objectContaining({ key: 'skill:/skills/skill-1/SKILL.md' }),
  )
  expect(onSelect).not.toHaveBeenCalled()
  fireEvent.click(screen.getAllByRole('option')[5]!)
  expect(later).toHaveBeenLastCalledWith(
    expect.objectContaining({ key: 'skill:/skills/skill-5/SKILL.md' }),
  )

  // A narrower query lists the rows that still match, in rank order.
  view.rerender(picker({ marker: '$', query: 'skill-19', start: 0, end: 9 }, later))
  expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual(
    [19, 190, 191, 192, 193, 194, 195, 196, 197, 198, 199].map(
      (index) => `skill-${index}Skill number ${index}`,
    ),
  )
})
