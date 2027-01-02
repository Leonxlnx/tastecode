// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectMenu } from './ProjectMenu'
import { removePlace } from './store'

vi.mock('./store', () => ({ pinPlace: vi.fn(), removePlace: vi.fn() }))
vi.mock('../../running', () => ({ drawRunning: () => {} }))
vi.mock('../../menu', () => ({ light: vi.fn() }))
const memory = vi.hoisted(() => ({ offered: false, showOf: vi.fn() }))
vi.mock('../memories/memories', () => ({
  useMemoryOffered: () => memory.offered,
  showMemoryOf: memory.showOf,
}))

afterEach(cleanup)

it('keeps removal separate from Delete chats and shows the question through the exit', () => {
  const place = { name: 'Docs', path: 'E:/docs', created: 1, pinned: false }
  const chat = { id: 'one', title: 'One', project: place.path, created: 1, updated: 1 }
  const host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  const props = {
    open: true,
    place,
    chats: [{ ...chat, status: 'idle' as const }],
    look: {},
    anchor: { current: host },
    point: { x: 20, y: 30 },
    fromKeys: false,
    onRename: vi.fn(),
    onLook: vi.fn(),
    onMove: vi.fn(),
    onChoose: vi.fn(),
    onDelete: vi.fn(),
    onGone: vi.fn(),
    onFolder: vi.fn(),
    onClose: vi.fn(),
  }
  const { rerender } = render(<ProjectMenu {...props} />, { container: host })
  const ask = () => fireEvent.click(screen.getByText('Remove from sidebar'))
  const prompt = () => screen.getByRole('dialog', { name: 'Remove from sidebar?' })

  ask()
  expect(screen.queryByText('Delete chats')).toBeNull()
  fireEvent.keyDown(prompt(), { key: 'Escape' })
  expect(screen.getByText('Delete chats')).toBeTruthy()
  ask()
  fireEvent.click(within(prompt()).getByText('Cancel'))
  expect(removePlace).not.toHaveBeenCalled()

  ask()
  rerender(<ProjectMenu {...props} chats={[{ ...chat, status: 'running' }]} />)
  expect(prompt().textContent).toContain('1 active chat will stop.')
  fireEvent.keyDown(prompt(), { key: 'Enter', repeat: true })
  expect(removePlace).not.toHaveBeenCalled()
  fireEvent.click(within(prompt()).getByRole('button', { name: 'Remove' }))
  expect(removePlace).toHaveBeenCalledExactlyOnceWith(place.path)
  expect(props.onGone).toHaveBeenCalledExactlyOnceWith(chat.id)
  rerender(<ProjectMenu {...props} open={false} place={undefined} chats={[]} />)
  expect(prompt().hasAttribute('data-closing')).toBe(true)
  expect(prompt().textContent).toContain('1 active chat will stop.')
})

it('hands all the chats over at once to be deleted, and starts choosing among them', () => {
  const place = { name: 'Docs', path: 'E:/docs', created: 1, pinned: false }
  const chat = (id: string) =>
    ({ id, title: id, project: place.path, created: 1, updated: 1, status: 'idle' }) as const
  const host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  const props = {
    open: true,
    place,
    chats: [chat('one'), chat('two')],
    look: {},
    anchor: { current: host },
    point: { x: 20, y: 30 },
    fromKeys: false,
    onRename: vi.fn(),
    onLook: vi.fn(),
    onMove: vi.fn(),
    onChoose: vi.fn(),
    onDelete: vi.fn(),
    onGone: vi.fn(),
    onFolder: vi.fn(),
    onClose: vi.fn(),
  }
  const { rerender } = render(<ProjectMenu {...props} />, { container: host })
  fireEvent.click(screen.getByText('Select chats'))
  expect(props.onChoose).toHaveBeenCalledExactlyOnceWith()

  fireEvent.click(screen.getByText('Delete chats'))
  expect(props.onDelete).not.toHaveBeenCalled()
  const prompt = screen.getByRole('group', { name: 'Delete chats' })
  fireEvent.click(within(prompt).getByRole('button', { name: 'Delete' }))
  expect(props.onDelete).toHaveBeenCalledExactlyOnceWith(['one', 'two'])

  // With one chat there is nothing to choose among.
  rerender(<ProjectMenu {...props} chats={[chat('one')]} />)
  expect(screen.queryByText('Select chats')).toBeNull()
})

it('leads to what is remembered for the project, where the server remembers anything', () => {
  const place = { name: 'Docs', path: 'E:/docs', created: 1, pinned: false }
  const host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  const props = {
    open: true,
    place,
    chats: [],
    look: {},
    anchor: { current: host },
    point: { x: 20, y: 30 },
    fromKeys: false,
    onRename: vi.fn(),
    onLook: vi.fn(),
    onMove: vi.fn(),
    onChoose: vi.fn(),
    onDelete: vi.fn(),
    onGone: vi.fn(),
    onFolder: vi.fn(),
    onClose: vi.fn(),
  }
  const { rerender } = render(<ProjectMenu {...props} />, { container: host })
  expect(screen.queryByText('Memory')).toBeNull()

  memory.offered = true
  rerender(<ProjectMenu {...props} place={{ ...place }} />)
  fireEvent.click(screen.getByText('Memory'))
  expect(memory.showOf).toHaveBeenCalledExactlyOnceWith(place.path)
  expect(props.onClose).toHaveBeenCalled()
})
