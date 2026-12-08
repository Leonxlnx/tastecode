// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TestTransport } from '../../../ui/src/engine/lib/test-transport.js'
import { SessionSearch } from './SessionSearch.js'

type SelectProps = ComponentProps<(typeof import('./AppSelect.js'))['AppSelect']>
const projectSelects = vi.hoisted(() => [] as Array<{ options: unknown; labels: string[] }>)

vi.mock('./AppSelect.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./AppSelect.js')>()
  return {
    ...original,
    AppSelect: (props: SelectProps) => {
      if (props.ariaLabel === 'Project') {
        projectSelects.push({
          options: props.options,
          labels: props.options.map((option) => String(option.label)),
        })
      }
      return <original.AppSelect {...props} />
    },
  }
})

afterEach(() => {
  cleanup()
  projectSelects.length = 0
})

const chat = (id: string, status: string) => ({
  id,
  title: `Chat ${id}`,
  provider: 'codex' as const,
  createdAt: 1,
  status,
})
const library = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    path: `/work/project-${index}`,
    ...(index % 2 ? { name: `Project ${index}` } : {}),
    sessions: [chat(`chat-${index}`, 'idle')],
  }))

it('keeps the project choices of an open search through chat status changes', () => {
  const props = { transport: new TestTransport(), onSelect: vi.fn(), onClose: vi.fn() }
  let projects = library(200)
  const view = render(<SessionSearch {...props} projects={projects} />)
  expect(projectSelects).toHaveLength(1)
  const shown = projectSelects[0]!

  // One chat somewhere starts or stops working: a new list, the same paths and names.
  for (let update = 0; update < 100; update += 1) {
    const index = (update * 37) % projects.length
    projects = projects.map((project, at) =>
      at === index
        ? { ...project, sessions: [chat(`chat-${at}`, update % 2 ? 'idle' : 'working')] }
        : project,
    )
    view.rerender(<SessionSearch {...props} projects={projects} />)
  }

  // Before this was 101 draws of the picker and 100 new lists of 201 choices.
  expect(projectSelects).toHaveLength(1)
  expect(shown.labels).toHaveLength(201)
  expect(shown.labels.slice(0, 3)).toEqual(['All projects', 'project-0', 'Project 1'])
})

it('lists a renamed, added, removed or moved project at once', () => {
  const props = { transport: new TestTransport(), onSelect: vi.fn(), onClose: vi.fn() }
  const [first, second, third] = library(3) as [
    ReturnType<typeof library>[number],
    ReturnType<typeof library>[number],
    ReturnType<typeof library>[number],
  ]
  const view = render(<SessionSearch {...props} projects={[first, second, third]} />)
  const shown = (projects: ComponentProps<typeof SessionSearch>['projects']) => {
    view.rerender(<SessionSearch {...props} projects={projects} />)
    return projectSelects.at(-1)!.labels
  }

  expect(shown([first, { ...second, name: 'Renamed' }, third])).toEqual([
    'All projects',
    'project-0',
    'Renamed',
    'project-2',
  ])
  expect(shown([first, second, third, { path: '/work/new', sessions: [] }])).toEqual([
    'All projects',
    'project-0',
    'Project 1',
    'project-2',
    'new',
  ])
  expect(shown([first, third])).toEqual(['All projects', 'project-0', 'project-2'])
  expect(shown([third, first])).toEqual(['All projects', 'project-2', 'project-0'])
  // A project that lost its name falls back to its folder.
  expect(shown([third, { ...second, name: undefined }])).toEqual([
    'All projects',
    'project-2',
    'project-1',
  ])
  const draws = projectSelects.length
  expect(shown([{ ...third }, { ...second, name: undefined }])).toEqual([
    'All projects',
    'project-2',
    'project-1',
  ])
  expect(projectSelects).toHaveLength(draws)
})
