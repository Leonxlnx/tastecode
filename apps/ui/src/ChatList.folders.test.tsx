// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ChatSummary, FoldersState, HostMessage, Place } from '@yolren/contracts'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const line = vi.hoisted(() => ({
  hear: [] as ((message: unknown) => void)[],
  send: vi.fn(),
}))
vi.mock('./host', async (original) => ({
  ...(await original<typeof import('./host')>()),
  host: {
    available: true,
    engine: true,
    on: (listener: (message: unknown) => void) => {
      line.hear.push(listener)
      return () => {}
    },
    send: line.send,
  },
}))
vi.mock('./running', () => ({ drawRunning: () => {} }))
const openNewProject = vi.hoisted(() => vi.fn<(kind?: string, folder?: string | null) => void>())
vi.mock('./projectDialog', () => ({ openNewProject }))

const { ChatList } = await import('./ChatList')
const store = await import('./chat/store')
const { saveView, loadView } = await import('./chats')
const { ContextSheet } = await import('./features/folders/ContextSheet')
const { setDropFolder, showContextOf } = await import('./features/folders/folders')

const proto = HTMLElement.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => ({ finished: Promise.resolve(), cancel: () => {}, onfinish: null })

const say = (message: HostMessage) =>
  act(() => {
    for (const hear of line.hear) hear(message)
  })
const place = (name: string, pinned = false): Place => ({
  path: `E:/${name}`,
  name,
  pinned,
  created: 1,
})
const chat = (id: string, project: string, state: ChatSummary['state'] = 'idle'): ChatSummary => ({
  id,
  title: id,
  cwd: `E:/${project}`,
  agent: 'codex',
  created: 1,
  updated: 1,
  state,
  unread: false,
})
let now: FoldersState
const folders = (change: Partial<FoldersState> = {}) => {
  now = { ...now, ...change }
  say({ type: 'folders.state', state: now })
}
const asked = (type: string) =>
  line.send.mock.calls.map(([message]) => message).filter((one) => one.type === type)

beforeEach(() => {
  localStorage.clear()
  saveView({ organize: 'project', sort: 'updated', collapsed: [], more: [] })
  now = {
    known: true,
    available: true,
    folders: [
      { id: 'clients', name: 'Clients' },
      { id: 'bakery', name: 'Bakery', parent: 'clients' },
      { id: 'own', name: 'Own things' },
    ],
    places: { 'E:/shop': 'bakery', 'E:/yoga': 'clients' },
    contexts: [],
    answered: 1000,
  }
  vi.spyOn(store, 'useChats').mockReturnValue([
    chat('order form', 'shop', 'running'),
    chat('calendar', 'yoga'),
    chat('pdf', 'invoices'),
  ])
  render(
    <div className="nd">
      <ChatList selected={null} onSelect={vi.fn()} onNewChat={vi.fn()} onGone={vi.fn()} />
      <ContextSheet />
    </div>,
  )
  say({ type: 'places.list', places: [place('shop'), place('yoga'), place('invoices')] })
  folders()
  line.send.mockClear()
})
afterEach(() => {
  act(() => showContextOf(null))
  cleanup()
  vi.restoreAllMocks()
})

/** The rows of the list as they stand in each other, those folded away left out. */
const tree = () =>
  [...document.querySelectorAll('.yl-cproj__row')]
    .filter((row) => !row.closest('[inert]'))
    .map((row) => {
      let depth = 0
      for (
        let up = row.closest('.f-folder__in');
        up;
        up = up.parentElement!.closest('.f-folder__in')
      )
        depth += 1
      return `${'  '.repeat(depth)}${row.querySelector('.yl-cproj__name')!.textContent}`
    })
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>('.yl-cproj')].find(
    (one) => one.querySelector('.yl-cproj__name')!.textContent === name,
  )!
const choose = (name: string) => fireEvent.click(within(menu()).getByText(name))
/** The menu that is open: the one it came from is still on its way out. */
const menu = () =>
  [...document.querySelectorAll<HTMLElement>('.yl-dd:not([data-closing])')].find(
    (one) => !one.closest('[inert]'),
  )!

it('lists folders with what is in them, and then the projects in none', () => {
  expect(tree()).toEqual(['Clients', '  Bakery', '    shop', '  yoga', 'Own things', 'invoices'])
  expect(screen.getByText('Drag projects here')).toBeTruthy()
})

it('folds a folder, says there what runs inside, and remembers it', () => {
  fireEvent.click(row('Clients'))
  expect(tree()).toEqual(['Clients', 'Own things', 'invoices'])
  expect(row('Clients').querySelector('.yl-cproj__mark')).toBeTruthy()
  expect(loadView().collapsed).toEqual(['folder:clients'])
  fireEvent.click(row('Clients'))
  expect(tree()).toContain('    shop')
})

it('makes a folder inside of one, and its name is there to be typed', () => {
  fireEvent.contextMenu(row('Own things'))
  choose('New folder inside')
  const [made] = asked('folders.save')
  expect(made).toMatchObject({ folder: { name: 'New folder', parent: 'own' }, projects: [] })
  folders({
    folders: [...now.folders, { id: 'new', name: 'New folder', parent: 'own' }],
    made: { ask: made.ask, id: 'new' },
  })
  const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Folder name' })
  expect(field.value).toBe('New folder')
  fireEvent.change(field, { target: { value: 'Games' } })
  fireEvent.keyDown(field, { key: 'Enter' })
  expect(asked('folders.save').at(-1)).toEqual({
    type: 'folders.save',
    folder: { id: 'new', name: 'Games' },
  })
  expect(tree()).toContain('  Games')
})

it('offers the stack of a folder where a project has its plain folder, and goes back to it', () => {
  folders({
    folders: now.folders.map((one) => (one.id === 'own' ? { ...one, icon: 'star' } : one)),
  })
  fireEvent.contextMenu(row('Own things'))
  choose('Icon and color…')
  const plain = screen.getByRole('option', { name: 'Folder' })
  expect(plain.innerHTML).toBe(row('Clients').querySelector('.nd-icon')!.outerHTML)
  fireEvent.click(plain)
  expect(asked('folders.save').at(-1)).toEqual({
    type: 'folders.save',
    folder: { id: 'own', name: 'Own things' },
  })
})

it('makes a project inside of a folder', () => {
  fireEvent.contextMenu(row('Bakery'))
  choose('New project inside…')
  expect(openNewProject).toHaveBeenCalledExactlyOnceWith(undefined, 'bakery')
})

it('marks the folder that something from outside would go into', () => {
  const marked = () =>
    [...document.querySelectorAll('[data-into]')].map((one) => one.getAttribute('data-folder'))
  act(() => setDropFolder('bakery'))
  expect(marked()).toEqual(['bakery'])
  act(() => setDropFolder(null))
  expect(marked()).toEqual([])
})

it('moves a project where the menu says, and shows it at once', () => {
  fireEvent.contextMenu(row('invoices'))
  choose('Move to folder…')
  choose('Bakery')
  expect(asked('folders.place')).toEqual([
    { type: 'folders.place', projects: ['E:/invoices'], into: 'bakery' },
  ])
  expect(tree().slice(0, 4)).toContain('    invoices')
})

it('moves a folder only where it fits', () => {
  fireEvent.contextMenu(row('Clients'))
  choose('Move to folder…')
  expect(within(menu()).queryByText('Bakery')).toBeNull()
  choose('Own things')
  expect(asked('folders.move')).toEqual([{ type: 'folders.move', folder: 'clients', into: 'own' }])
  expect(tree().slice(0, 3)).toEqual(['Own things', '  Clients', '    Bakery'])
})

it('puts a moved folder into a new one', () => {
  fireEvent.contextMenu(row('Own things'))
  choose('Move to folder…')
  choose('New folder')
  const [made] = asked('folders.save')
  folders({
    folders: [...now.folders, { id: 'new', name: 'New folder' }],
    made: { ask: made.ask, id: 'new' },
  })
  expect(asked('folders.move')).toEqual([{ type: 'folders.move', folder: 'own', into: 'new' }])
})

it('changes places with the folder beside it by the keyboard', () => {
  fireEvent.keyDown(row('Own things'), { key: 'ArrowUp', altKey: true })
  expect(asked('folders.move')).toEqual([
    { type: 'folders.move', folder: 'own', into: null, before: 'clients' },
  ])
  expect(tree()[0]).toBe('Own things')
  line.send.mockClear()
  fireEvent.keyDown(row('Own things'), { key: 'ArrowUp', altKey: true })
  expect(asked('folders.move')).toEqual([])
})

it('leaves a folder where it is when its own place is picked again', () => {
  fireEvent.contextMenu(row('Clients'))
  choose('Move to folder…')
  choose('Top of the list')
  expect(asked('folders.move')).toEqual([])
  expect(tree()[0]).toBe('Clients')
})

it('marks the row that is being moved, and no other', () => {
  fireEvent.contextMenu(row('Clients'))
  fireEvent.keyDown(menu(), { key: 'Escape' })
  fireEvent.contextMenu(row('invoices'))
  choose('Move to folder…')
  const marked = [...document.querySelectorAll('.yl-cproj__row[data-menu] .yl-cproj__name')]
  expect(marked.map((one) => one.textContent)).toEqual(['invoices'])
})

it('goes on from the moved row by the keyboard', () => {
  row('invoices').focus()
  fireEvent.contextMenu(row('invoices'), { button: 0 })
  choose('Move to folder…')
  // Up from the place it has, round to the last rows: New folder, and the folder over it.
  fireEvent.keyDown(menu(), { key: 'ArrowUp' })
  fireEvent.keyDown(menu(), { key: 'ArrowUp' })
  fireEvent.keyDown(menu(), { key: 'Enter' })
  expect(asked('folders.place')).toEqual([
    { type: 'folders.place', projects: ['E:/invoices'], into: 'own' },
  ])
  expect(document.activeElement).toBe(row('invoices'))
})

it('ends the naming of a folder that goes away meanwhile', () => {
  fireEvent.keyDown(row('Own things'), { key: 'F2' })
  expect(screen.getByRole('textbox', { name: 'Folder name' })).toBeTruthy()
  folders({ folders: now.folders.filter((one) => one.id !== 'own') })
  folders({ folders: [...now.folders, { id: 'own', name: 'Own things' }] })
  expect(screen.queryByRole('textbox', { name: 'Folder name' })).toBeNull()
})

it('keeps a name half written when its folder is moved in another window', () => {
  fireEvent.keyDown(row('Own things'), { key: 'F2' })
  const field = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Folder name' })
  fireEvent.change(field(), { target: { value: 'Own gam' } })
  folders({
    folders: now.folders.map((one) => (one.id === 'own' ? { ...one, parent: 'clients' } : one)),
  })
  expect(field().value).toBe('Own gam')
})

it('chooses chats as they stand, and none in between that is elsewhere', () => {
  // On screen: Own things with yoga in it, then shop, then invoices.
  folders({ places: { 'E:/yoga': 'own' } })
  const main = (title: string) =>
    [...document.querySelectorAll<HTMLElement>('.yl-crow__main')].find((one) =>
      one.textContent!.includes(title),
    )!
  fireEvent.click(main('order form'), { shiftKey: true })
  fireEvent.click(main('pdf'), { shiftKey: true })
  const chosen = [...document.querySelectorAll('[data-chosen] .yl-crow__main')]
  expect(chosen).toEqual([main('order form'), main('pdf')])
})

it('says why a folder looks empty when its chats stand elsewhere', () => {
  vi.mocked(store.useChats).mockReturnValue([
    { ...chat('calendar', 'yoga'), pinned: true },
    chat('pdf', 'invoices'),
  ])
  folders({ places: { 'E:/yoga': 'own' } })
  const own = row('Own things').closest('.f-folder')!
  expect(own.textContent).toContain('Its chat is pinned')
  expect(own.textContent).not.toContain('Drag projects here')
})

it('asks before a folder goes, and what was in it moves up', () => {
  fireEvent.contextMenu(row('Bakery'))
  choose('Delete folder')
  const sure = screen.getByRole('dialog', { name: 'Delete this folder?' })
  expect(sure.textContent).toContain('What is in it moves to Clients.')
  expect(asked('folders.remove')).toEqual([])
  fireEvent.click(within(sure).getByRole('button', { name: 'Delete' }))
  expect(asked('folders.remove')).toEqual([{ type: 'folders.remove', folder: 'bakery' }])
  expect(tree()).toEqual(['Clients', '  shop', '  yoga', 'Own things', 'invoices'])
})

it('offers nothing of it where the server keeps no folders', () => {
  folders({ available: false, folders: [], places: {} })
  expect(tree().toSorted()).toEqual(['invoices', 'shop', 'yoga'])
  fireEvent.contextMenu(row('shop'))
  expect(within(menu()).queryByText('Move to folder…')).toBeNull()
  expect(within(menu()).queryByText('Context…')).toBeNull()
})

const sheet = () => screen.getByRole('dialog', { name: /^Context of/ })
const text = () => within(sheet()).getByRole<HTMLTextAreaElement>('textbox')
/** What the sheet warns of; one that is on its way out does not count. */
const warning = () =>
  within(sheet())
    .queryAllByRole('alert')
    .find((one) => !one.closest('[inert]'))?.textContent

it('writes down what agents should know in a project, and shows what holds from around it', () => {
  folders({
    contexts: [{ of: { folder: 'clients' }, text: 'Write in German.', files: ['E:/style.md'] }],
  })
  fireEvent.contextMenu(row('shop'))
  choose('Context…')
  expect(sheet().getAttribute('aria-label')).toBe('Context of shop')
  const from = within(sheet()).getByRole('button', { name: /From Clients/ })
  fireEvent.click(from)
  expect(from.getAttribute('aria-expanded')).toBe('true')
  const save = within(sheet()).getByRole('button', { name: 'Save' })
  fireEvent.click(save)
  expect(asked('folders.context')).toEqual([])
  fireEvent.change(text(), { target: { value: ' A shop for bread. ' } })
  fireEvent.keyDown(text(), { key: 'Enter', ctrlKey: true })
  const [told] = asked('folders.context')
  expect(told.context).toEqual({ of: { project: 'E:/shop' }, text: 'A shop for bread.', files: [] })
  folders({ failed: { n: 1, ask: told.ask, why: 'There is a key in it.' } })
  expect(warning()).toBe('There is a key in it.')
  fireEvent.change(text(), { target: { value: 'A shop.' } })
  expect(warning()).toBeUndefined()
  fireEvent.click(within(sheet()).getByRole('button', { name: 'Save' }))
  folders({ saved: asked('folders.context')[1].ask })
  expect(sheet().hasAttribute('data-closing')).toBe(true)
})

it('takes a context away when it is emptied, and never drops written words at one Escape', () => {
  folders({ contexts: [{ of: { folder: 'own' }, text: 'Just for fun.', files: [] }] })
  act(() => showContextOf({ folder: 'own' }))
  expect(text().value).toBe('Just for fun.')
  fireEvent.change(text(), { target: { value: '' } })
  expect(within(sheet()).getByRole('button', { name: 'Remove' })).toBeTruthy()
  fireEvent.keyDown(text(), { key: 'Escape' })
  expect(sheet().hasAttribute('data-closing')).toBe(false)
  const cancel = within(sheet()).getByRole('button', { name: 'Cancel' })
  expect(document.activeElement).toBe(cancel)
  fireEvent.keyDown(cancel, { key: 'Escape' })
  expect(sheet().hasAttribute('data-closing')).toBe(true)
  expect(asked('folders.context')).toEqual([])
})

it('takes over what another window saved, and says so before it is written over', () => {
  const kept = (words: string) =>
    folders({ contexts: [{ of: { folder: 'own' }, text: words, files: [] }] })
  kept('Just for fun.')
  act(() => showContextOf({ folder: 'own' }))
  kept('Just for fun. No deadlines.')
  expect(text().value).toBe('Just for fun. No deadlines.')
  expect(warning()).toBeUndefined()
  fireEvent.change(text(), { target: { value: 'Mine.' } })
  kept('Theirs.')
  expect(text().value).toBe('Mine.')
  expect(warning()).toContain('changed in another window')
})

it('keeps words that were not saved after the sheet was closed', () => {
  act(() => showContextOf({ folder: 'own' }))
  fireEvent.change(text(), { target: { value: 'A lot of words.' } })
  fireEvent.click(within(sheet()).getByRole('button', { name: 'Save' }))
  const [told] = asked('folders.context')
  act(() => showContextOf(null))
  folders({ failed: { n: 2, ask: told.ask, why: 'The server is away.' } })
  act(() => showContextOf({ folder: 'own' }))
  expect(text().value).toBe('A lot of words.')
  // Once: the next time it is what is kept there.
  act(() => showContextOf(null))
  act(() => showContextOf({ folder: 'own' }))
  expect(text().value).toBe('')
})

it('offers no context before what there is has been read', () => {
  folders({ known: false })
  fireEvent.contextMenu(row('shop'))
  expect(within(menu()).queryByText('Context…')).toBeNull()
})
