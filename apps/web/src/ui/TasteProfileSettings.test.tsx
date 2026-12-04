// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { MethodName, ProjectDesign, TasteFact, TasteProfile } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { TestTransport } from '../test-transport.js'
import type { Transport } from '../transport.js'
import { TasteProfileSettings, factDay, type TasteProject } from './TasteProfileSettings.js'

afterEach(cleanup)

const SHOP = 'C:\\work\\shop'
const ADMIN = 'C:\\work\\admin'
const PROJECTS: TasteProject[] = [
  { path: SHOP, name: 'Shop' },
  { path: ADMIN },
  { path: 'C:\\chats\\2026-12-04', name: 'A chat without a project', chat: true },
]

const fact = (id: string, text: string, date = '2026-12-04'): TasteFact => ({ id, text, date })
const words = (text: string, facts: TasteFact[]) =>
  [text, ...facts.map((entry) => entry.text)].join(' ').match(/\S+/g)?.length ?? 0

/** A server's worth of taste state, answering the way the real one does. */
function tasteServer(
  start: {
    profile?: Partial<TasteProfile>
    designs?: Record<string, Partial<ProjectDesign>>
    fail?: Partial<Record<MethodName, string>>
  } = {},
) {
  const state = {
    enabled: start.profile?.enabled ?? true,
    text: start.profile?.text ?? '',
    facts: start.profile?.facts ?? [],
    designs: new Map<string, { text: string; facts: TasteFact[] }>(
      Object.entries(start.designs ?? {}).map(([path, design]) => [
        path,
        { text: design.text ?? '', facts: design.facts ?? [] },
      ]),
    ),
    fail: { ...start.fail },
  }
  const profile = (): TasteProfile => ({
    enabled: state.enabled,
    text: state.text,
    facts: state.facts,
    promptWords: words(state.text, state.facts),
  })
  const design = (projectPath: string): ProjectDesign => {
    const kept = state.designs.get(projectPath) ?? { text: '', facts: [] }
    return { projectPath, ...kept, promptWords: words(kept.text, kept.facts) }
  }
  const transport = new TestTransport((method, raw) => {
    const failure = state.fail[method]
    if (failure) throw new Error(failure)
    const params = raw as Record<string, string | boolean | undefined>
    const kept = () => {
      const path = String(params['projectPath'])
      const entry = state.designs.get(path) ?? { text: '', facts: [] }
      state.designs.set(path, entry)
      return entry
    }
    switch (method) {
      case 'taste.profile':
        return profile()
      case 'taste.updateProfile':
        if (typeof params['text'] === 'string') state.text = params['text'].trim()
        if (typeof params['enabled'] === 'boolean') state.enabled = params['enabled']
        return profile()
      case 'taste.forgetFact':
        state.facts = state.facts.filter((entry) => entry.id !== params['id'])
        return profile()
      case 'taste.project':
        return design(String(params['projectPath']))
      case 'taste.updateProject':
        kept().text = String(params['text']).trim()
        return design(String(params['projectPath']))
      case 'taste.forgetProjectFact': {
        const entry = kept()
        entry.facts = entry.facts.filter((saved) => saved.id !== params['id'])
        return design(String(params['projectPath']))
      }
      default:
        throw new Error(`unexpected ${method}`)
    }
  })
  const sent = (method: MethodName) =>
    transport.requests.filter((request) => request.method === method).map(({ params }) => params)
  return { transport, state, sent }
}

const taste = () => screen.getByRole('region', { name: 'Taste' })
const projectDesign = () => screen.getByRole('region', { name: 'Project design' })
const aboutYou = () => screen.findByLabelText<HTMLTextAreaElement>(/^About you/)
const designNotes = () => screen.findByLabelText<HTMLTextAreaElement>(/^Design notes/)
const save = (region: HTMLElement) => within(region).getByRole('button', { name: 'Save' })

describe('taste profile settings', () => {
  it('shows the profile: the switch, the user text, the saved facts and what a chat gets', async () => {
    const server = tasteServer({
      profile: {
        text: 'Dark, quiet, flat controls.',
        facts: [fact('a', 'Uses pnpm, never npm'), fact('b', 'Prefers Inter', '2026-11-30')],
      },
    })
    render(<TasteProfileSettings transport={server.transport} projects={PROJECTS} />)

    expect(screen.getByText('Loading taste profile…')).toBeTruthy()
    expect((await aboutYou()).value).toBe('Dark, quiet, flat controls.')
    const region = taste()
    expect(
      within(region)
        .getByRole('switch', { name: 'Use taste profile' })
        .getAttribute('aria-checked'),
    ).toBe('true')
    expect(within(region).getByText(/save what they learn/)).toBeTruthy()
    expect(
      within(region).getByText('Each chat gets about 10 words of this, saved facts included.'),
    ).toBeTruthy()
    const rows = Array.from(region.querySelectorAll('.set-row__name'), (row) => row.textContent)
    expect(rows).toEqual(['Use taste profile', 'Uses pnpm, never npm', 'Prefers Inter'])
    expect(within(region).getByText(factDay('2026-11-30'))).toBeTruthy()
    // Nothing is saved until the text changes.
    expect(save(region).hasAttribute('disabled')).toBe(true)
  })

  it('says so when there is nothing yet', async () => {
    const server = tasteServer()
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    expect((await aboutYou()).value).toBe('')
    expect(within(taste()).getByText('Nothing goes to chats yet.')).toBeTruthy()
    expect(
      within(taste()).getByText(/^Nothing yet\. Agents save short facts about you/),
    ).toBeTruthy()
    expect(
      within(projectDesign()).getByText('Add a project to keep design notes for it.'),
    ).toBeTruthy()
    expect(server.sent('taste.project')).toEqual([])
  })

  it('saves an edit and shows the text the server kept', async () => {
    const server = tasteServer({ profile: { text: 'Old.' } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    const field = await aboutYou()
    fireEvent.change(field, { target: { value: '  I like Inter.  ' } })
    expect(save(taste()).hasAttribute('disabled')).toBe(false)
    fireEvent.click(save(taste()))
    await waitFor(() => expect(field.value).toBe('I like Inter.'))
    expect(server.sent('taste.updateProfile')).toEqual([{ text: '  I like Inter.  ' }])
    expect(save(taste()).hasAttribute('disabled')).toBe(true)
    expect(
      within(taste()).getByText('Each chat gets about 3 words of this, saved facts included.'),
    ).toBeTruthy()
  })

  it('keeps the draft and says why when a save fails', async () => {
    const server = tasteServer({
      profile: { text: 'Old.' },
      fail: { 'taste.updateProfile': 'profile.md is larger than 512 KB.' },
    })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    const field = await aboutYou()
    fireEvent.change(field, { target: { value: 'New words.' } })
    fireEvent.click(save(taste()))
    expect((await screen.findByRole('alert')).textContent).toContain('larger than 512 KB')
    expect(field.value).toBe('New words.')
    expect(save(taste()).hasAttribute('disabled')).toBe(false)
    // A change from elsewhere does not take the unsaved words away.
    server.state.fail = {}
    server.state.text = 'Edited in another window.'
    act(() => server.transport.emit('taste.changed', {}))
    await waitFor(() => expect(server.sent('taste.profile')).toHaveLength(2))
    expect(field.value).toBe('New words.')
  })

  it('deletes one saved fact', async () => {
    const server = tasteServer({
      profile: { facts: [fact('a', 'Uses pnpm, never npm'), fact('b', 'Prefers Inter')] },
    })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await aboutYou()
    fireEvent.click(within(taste()).getByRole('button', { name: 'Delete: Uses pnpm, never npm' }))
    await waitFor(() => expect(within(taste()).queryByText('Uses pnpm, never npm')).toBeNull())
    expect(server.sent('taste.forgetFact')).toEqual([{ id: 'a' }])
    expect(within(taste()).getByText('Prefers Inter')).toBeTruthy()
  })

  it('turns the whole profile off and on again, keeping the text', async () => {
    const server = tasteServer({ profile: { text: 'Dark, quiet, flat controls.' } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await aboutYou()
    const toggle = within(taste()).getByRole('switch', { name: 'Use taste profile' })
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(server.sent('taste.updateProfile')).toEqual([{ enabled: false }])
    expect(within(taste()).getByText(/Agents get none of it and cannot add to it/)).toBeTruthy()
    // What a chat gets is no longer a word count: it is nothing.
    expect(
      within(taste()).getByText('Chats get none of this while the taste profile is off.'),
    ).toBeTruthy()
    expect(within(taste()).queryByText(/Each chat gets about/)).toBeNull()
    expect((await aboutYou()).value).toBe('Dark, quiet, flat controls.')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(server.sent('taste.updateProfile')).toEqual([{ enabled: false }, { enabled: true }])
  })

  it('shows a fact an agent saved while the page is open', async () => {
    const server = tasteServer()
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await aboutYou()
    server.state.facts = [fact('a', 'Prefers dark UIs')]
    act(() => server.transport.emit('taste.changed', {}))
    expect(await within(taste()).findByText('Prefers dark UIs')).toBeTruthy()
  })

  it('shows the error when the profile cannot be read', async () => {
    const server = tasteServer({ fail: { 'taste.profile': 'profile.md is not a file.' } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    expect((await screen.findByRole('alert')).textContent).toBe('profile.md is not a file.')
    expect(screen.queryByLabelText(/^About you/)).toBeNull()
  })
})

describe('a server that does not answer as expected', () => {
  const answering = (reply: (method: string) => unknown) =>
    ({
      state: 'open',
      request: (method: string) => reply(method),
      on: () => undefined,
    }) as unknown as Transport

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['another shape', { ok: true }],
    ['a profile without its facts', { enabled: true, text: '', promptWords: 0 }],
  ])('shows nothing when the profile reply is %s', async (_name, reply) => {
    const view = render(
      <TasteProfileSettings
        transport={answering(() => Promise.resolve(reply))}
        projects={PROJECTS}
      />,
    )
    await waitFor(() => expect(view.container.textContent).toBe(''))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows the failure and nothing else when the server does not know the method', async () => {
    render(
      <TasteProfileSettings
        transport={answering(() => Promise.reject(new Error('Unknown method: taste.profile')))}
        projects={PROJECTS}
      />,
    )
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe(
      'Unknown method: taste.profile',
    )
    expect(screen.queryByLabelText(/^About you/)).toBeNull()
    expect(screen.queryByLabelText(/^Design notes/)).toBeNull()
  })

  it('does not throw when the request itself throws', async () => {
    render(
      <TasteProfileSettings
        transport={answering(() => {
          throw new Error('socket closed')
        })}
        projects={PROJECTS}
      />,
    )
    expect((await screen.findAllByRole('alert'))[0]!.textContent).toBe('socket closed')
  })

  it('keeps the profile and says so when only the design notes come back malformed', async () => {
    const server = tasteServer({ profile: { text: 'Dark.' } })
    const transport = answering((method) =>
      method === 'taste.project'
        ? Promise.resolve({ projectPath: SHOP })
        : server.transport.request(method as 'taste.profile', {}),
    )
    render(<TasteProfileSettings transport={transport} projects={PROJECTS} projectPath={SHOP} />)
    expect((await aboutYou()).value).toBe('Dark.')
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The design notes could not be read.',
    )
    expect(screen.queryByLabelText(/^Design notes/)).toBeNull()
  })

  it('keeps the draft when a save comes back malformed', async () => {
    const server = tasteServer({ profile: { text: 'Old.' } })
    const transport = answering((method) =>
      method === 'taste.updateProfile'
        ? Promise.resolve(undefined)
        : server.transport.request(method as 'taste.profile', {}),
    )
    render(<TasteProfileSettings transport={transport} projects={[]} />)
    const field = await aboutYou()
    fireEvent.change(field, { target: { value: 'New words.' } })
    fireEvent.click(save(taste()))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The taste profile could not be saved.',
    )
    expect(field.value).toBe('New words.')
  })
})

describe('project design settings', () => {
  it('opens on the project in use and leaves chat folders out of the choice', async () => {
    const server = tasteServer({
      designs: {
        [ADMIN]: { text: 'Dense tables.', facts: [fact('t', 'Uses Inter at 13/20 in tables')] },
      },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={ADMIN} />,
    )
    expect((await designNotes()).value).toBe('Dense tables.')
    expect(server.sent('taste.project')).toEqual([{ projectPath: ADMIN }])
    const region = projectDesign()
    expect(within(region).getByRole('combobox', { name: 'Project' }).textContent).toBe('admin')
    expect(within(region).getByText('Uses Inter at 13/20 in tables')).toBeTruthy()
    expect(
      within(region).getByText(
        'Each chat in this project gets about 8 words of this, saved facts included.',
      ),
    ).toBeTruthy()

    fireEvent.click(within(region).getByRole('combobox', { name: 'Project' }))
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Shop',
      'admin',
    ])
  })

  it('starts on the first project when none is in use, and switches to another', async () => {
    const server = tasteServer({
      designs: { [SHOP]: { text: 'Teal on sand.' }, [ADMIN]: { text: 'Dense tables.' } },
    })
    render(<TasteProfileSettings transport={server.transport} projects={PROJECTS} />)
    expect((await designNotes()).value).toBe('Teal on sand.')
    fireEvent.click(within(projectDesign()).getByRole('combobox', { name: 'Project' }))
    fireEvent.click(screen.getByRole('option', { name: 'admin' }))
    await waitFor(async () => expect((await designNotes()).value).toBe('Dense tables.'))
    expect(server.sent('taste.project')).toEqual([{ projectPath: SHOP }, { projectPath: ADMIN }])
  })

  it('saves a project’s notes and deletes one of its facts, for that project only', async () => {
    const server = tasteServer({
      designs: { [SHOP]: { facts: [fact('r', 'Buttons are flat, 6 px radius')] } },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    const field = await designNotes()
    fireEvent.change(field, { target: { value: 'Teal on sand.' } })
    fireEvent.click(save(projectDesign()))
    await waitFor(() =>
      expect(server.sent('taste.updateProject')).toEqual([
        { projectPath: SHOP, text: 'Teal on sand.' },
      ]),
    )
    await waitFor(() => expect(save(projectDesign()).hasAttribute('disabled')).toBe(true))

    fireEvent.click(
      within(projectDesign()).getByRole('button', {
        name: 'Delete: Buttons are flat, 6 px radius',
      }),
    )
    await waitFor(() =>
      expect(within(projectDesign()).queryByText('Buttons are flat, 6 px radius')).toBeNull(),
    )
    expect(server.sent('taste.forgetProjectFact')).toEqual([{ projectPath: SHOP, id: 'r' }])
    expect(server.state.designs.get(ADMIN)).toBeUndefined()
    expect(server.state.text).toBe('')
  })

  it('says a project’s chats get nothing while the profile is off', async () => {
    const server = tasteServer({
      profile: { enabled: false },
      designs: { [SHOP]: { text: 'Teal on sand.' } },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    expect((await designNotes()).value).toBe('Teal on sand.')
    await aboutYou()
    expect(
      within(projectDesign()).getByText('Chats get none of this while the taste profile is off.'),
    ).toBeTruthy()
    expect(within(projectDesign()).queryByText(/Each chat in this project/)).toBeNull()
  })

  it('reloads only for the project on screen when an agent saves a fact', async () => {
    const server = tasteServer()
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    await designNotes()
    server.state.designs.set(SHOP, { text: '', facts: [fact('n', 'Uses a 4 px spacing grid')] })
    act(() => server.transport.emit('taste.changed', { projectPath: ADMIN }))
    act(() => server.transport.emit('taste.changed', { projectPath: SHOP }))
    expect(await within(projectDesign()).findByText('Uses a 4 px spacing grid')).toBeTruthy()
    expect(server.sent('taste.project')).toEqual([{ projectPath: SHOP }, { projectPath: SHOP }])
    expect(server.sent('taste.profile')).toHaveLength(1)
  })
})

describe('factDay', () => {
  it('reads the day as a local date and leaves an odd value as it is', () => {
    expect(factDay('2026-12-04')).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(2026, 11, 4)),
    )
    expect(factDay('someday')).toBe('someday')
  })
})
