// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TestTransport } from '../../../ui/src/engine/lib/test-transport.js'
import { SessionSearch } from './SessionSearch.js'

const searched = vi.hoisted(() => [] as string[][])

vi.mock('../session-title-index.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../session-title-index.js')>()
  return {
    ...original,
    createSessionTitleSearcher: (): typeof original.searchSessionTitles => {
      const search = original.createSessionTitleSearcher()
      return (entries, terms, options) => {
        searched.push([...terms])
        return search(entries, terms, options)
      }
    },
  }
})

afterEach(() => {
  cleanup()
  searched.length = 0
})

it('tells the title search when the box is emptied, so it lets go of the last matches', () => {
  const projects = [
    {
      path: '/work/project',
      sessions: [
        { id: 'one', title: 'Regression planning', provider: 'codex' as const, createdAt: 1 },
      ],
    },
  ]
  render(
    <SessionSearch
      transport={new TestTransport(() => new Promise(() => undefined))}
      projects={projects}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  )
  const input = screen.getByLabelText('Search every chat')
  searched.length = 0

  fireEvent.change(input, { target: { value: 'reg' } })
  expect(searched).toEqual([['reg']])
  expect(screen.getByRole('option', { name: /^Regression planning,/ })).toBeTruthy()
  fireEvent.change(input, { target: { value: '' } })
  expect(searched).toEqual([['reg'], []])
  // Punctuation alone searches for nothing either.
  fireEvent.change(input, { target: { value: 'regr' } })
  fireEvent.change(input, { target: { value: '...' } })
  expect(searched).toEqual([['reg'], [], ['regr'], []])
  // Typing again finds the same chat.
  fireEvent.change(input, { target: { value: 'plan' } })
  expect(screen.getByRole('option', { name: /^Regression planning,/ })).toBeTruthy()
})
