// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { MethodName, ProjectDesign, TasteFact, TasteProfile } from '@harness/contracts'
import { afterEach, describe, expect, it } from 'vitest'
import { TestTransport } from '../test-transport.js'
import type { Transport } from '../transport.js'
import {
  TasteProfileSettings,
  clearTasteDrafts,
  factDay,
  type TasteProject,
} from './TasteProfileSettings.js'

afterEach(() => {
  cleanup()
  clearTasteDrafts()
})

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

type Deferred = { resolve: () => void; reject: (error: Error) => void }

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
    error: start.profile?.error,
    designs: new Map<string, { text: string; facts: TasteFact[]; error?: string }>(
      Object.entries(start.designs ?? {}).map(([path, design]) => [
        path,
        {
          text: design.text ?? '',
          facts: design.facts ?? [],
          ...(design.error ? { error: design.error } : {}),
        },
      ]),
    ),
    fail: { ...start.fail },
    /** Requests that wait here before they answer, by method; a test lets each one go. */
    hold: new Set<MethodName>(),
    held: [] as Array<Deferred & { method: MethodName; params: Record<string, unknown> }>,
  }
  const profile = (): TasteProfile => ({
    enabled: state.enabled,
    text: state.error ? '' : state.text,
    facts: state.error ? [] : state.facts,
    promptWords: state.error ? 0 : words(state.text, state.facts),
    ...(state.error ? { error: state.error } : {}),
  })
  const design = (projectPath: string): ProjectDesign => {
    const kept = state.designs.get(projectPath) ?? { text: '', facts: [] }
    return { projectPath, ...kept, promptWords: words(kept.text, kept.facts) }
  }
  const answer = (method: MethodName, params: Record<string, string | boolean | undefined>) => {
    const failure = state.fail[method]
    if (failure) throw new Error(failure)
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
  }
  const transport = new TestTransport(async (method, raw) => {
    const params = raw as Record<string, string | boolean | undefined>
    if (state.hold.has(method)) {
      await new Promise<void>((resolve, reject) =>
        state.held.push({ method, params, resolve, reject }),
      )
    }
    return answer(method, params)
  })
  const sent = (method: MethodName) =>
    transport.requests.filter((request) => request.method === method).map(({ params }) => params)
  /** Lets the oldest held request for `method` (and `projectPath`) answer. */
  const release = async (method: MethodName, projectPath?: string, error?: Error) => {
    const index = state.held.findIndex(
      (entry) =>
        entry.method === method &&
        (projectPath === undefined || entry.params['projectPath'] === projectPath),
    )
    if (index < 0) throw new Error(`nothing held for ${method}`)
    const [entry] = state.held.splice(index, 1)
    await act(async () => {
      if (error) entry!.reject(error)
      else entry!.resolve()
      await Promise.resolve()
    })
  }
  return { transport, state, sent, release }
}

const taste = () => screen.getByRole('region', { name: 'Taste' })
const projectDesign = () => screen.getByRole('region', { name: 'Project design' })
const aboutYou = () => screen.findByLabelText<HTMLTextAreaElement>(/^About you/)
const designNotes = () => screen.findByLabelText<HTMLTextAreaElement>(/^Design notes/)
const save = (region: HTMLElement) => within(region).getByRole('button', { name: 'Save' })
const chooseProject = (name: string) => {
  fireEvent.click(within(projectDesign()).getByRole('combobox', { name: 'Project' }))
  fireEvent.click(screen.getByRole('option', { name }))
}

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
    const field = await aboutYou()
    expect(field.value).toBe('Dark, quiet, flat controls.')
    const region = taste()
    expect(
      within(region)
        .getByRole('switch', { name: 'Use taste profile' })
        .getAttribute('aria-checked'),
    ).toBe('true')
    expect(within(region).getByText(/^Chats you start from now on read your taste/)).toBeTruthy()
    const hint = within(region).getByText(
      'A new chat gets about 10 words of this, saved facts included.',
    )
    // The hint describes the field for assistive technology.
    expect(field.getAttribute('aria-describedby')).toBe(hint.id)
    const rows = Array.from(region.querySelectorAll('.set-row__name'), (row) => row.textContent)
    expect(rows).toEqual(['Use taste profile', 'Uses pnpm, never npm', 'Prefers Inter'])
    // Nothing is saved until the text changes.
    expect(save(region).hasAttribute('disabled')).toBe(true)
  })

  it('says so when there is nothing yet', async () => {
    const server = tasteServer()
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    expect((await aboutYou()).value).toBe('')
    expect(within(taste()).getByText('Nothing goes to chats yet.')).toBeTruthy()
    expect(
      within(taste()).getByText(/^Nothing yet\. Agents save short facts about your taste/),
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
      within(taste()).getByText('A new chat gets about 3 words of this, saved facts included.'),
    ).toBeTruthy()
  })

  it('settles a save that the server tidied back to what was already saved', async () => {
    const server = tasteServer({ profile: { text: 'Flat.' } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    const field = await aboutYou()
    fireEvent.change(field, { target: { value: 'Flat. ' } })
    expect(save(taste()).hasAttribute('disabled')).toBe(false)
    fireEvent.click(save(taste()))
    // The kept text equals the old one, so nothing else would bring the field back.
    await waitFor(() => expect(field.value).toBe('Flat.'))
    expect(save(taste()).hasAttribute('disabled')).toBe(true)
    expect(server.sent('taste.updateProfile')).toEqual([{ text: 'Flat. ' }])
  })

  it('keeps what the user typed while a save was on its way', async () => {
    const server = tasteServer({ profile: { text: 'Old.' } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    const field = await aboutYou()
    server.state.hold.add('taste.updateProfile')
    fireEvent.change(field, { target: { value: 'First thought.' } })
    fireEvent.click(save(taste()))
    await waitFor(() => expect(server.state.held).toHaveLength(1))
    fireEvent.change(field, { target: { value: 'First thought. And a second.' } })
    await server.release('taste.updateProfile')
    await waitFor(() => expect(save(taste()).textContent).toBe('Save'))
    expect(field.value).toBe('First thought. And a second.')
    expect(save(taste()).hasAttribute('disabled')).toBe(false)
  })

  it('keeps the draft and says why when a save fails', async () => {
    const server = tasteServer({
      profile: { text: 'Old.' },
      fail: { 'taste.updateProfile': 'Could not write profile.md.' },
    })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    const field = await aboutYou()
    fireEvent.change(field, { target: { value: 'New words.' } })
    fireEvent.click(save(taste()))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not write profile.md.')
    expect(field.value).toBe('New words.')
    expect(save(taste()).hasAttribute('disabled')).toBe(false)
    // A change from elsewhere arrives and is shown, but does not take the unsaved words away.
    server.state.fail = {}
    server.state.text = 'Edited in another window.'
    server.state.facts = [fact('n', 'Arrived with the refresh')]
    act(() => server.transport.emit('taste.changed', {}))
    expect(await within(taste()).findByText('Arrived with the refresh')).toBeTruthy()
    expect(field.value).toBe('New words.')
  })

  it('deletes one saved fact and hands the keyboard to the one that takes its place', async () => {
    const server = tasteServer({
      profile: {
        facts: [fact('a', 'Uses pnpm, never npm'), fact('b', 'Prefers Inter'), fact('c', 'Flat')],
      },
    })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    const field = await aboutYou()
    const remove = (text: string) =>
      within(taste()).getByRole('button', { name: `Delete: ${text}` })
    remove('Prefers Inter').focus()
    fireEvent.click(remove('Prefers Inter'))
    await waitFor(() => expect(within(taste()).queryByText('Prefers Inter')).toBeNull())
    expect(server.sent('taste.forgetFact')).toEqual([{ id: 'b' }])
    expect(document.activeElement).toBe(remove('Flat'))
    // The last in the list: the one before it.
    fireEvent.click(remove('Flat'))
    await waitFor(() => expect(within(taste()).queryByText('Flat')).toBeNull())
    expect(document.activeElement).toBe(remove('Uses pnpm, never npm'))
    // None left: the text above the list.
    fireEvent.click(remove('Uses pnpm, never npm'))
    await waitFor(() =>
      expect(within(taste()).queryAllByRole('button', { name: /^Delete: / })).toEqual([]),
    )
    expect(document.activeElement).toBe(field)
  })

  it('turns the whole profile off and on again, keeping the text', async () => {
    const server = tasteServer({ profile: { text: 'Dark, quiet, flat controls.' } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await aboutYou()
    const toggle = within(taste()).getByRole('switch', { name: 'Use taste profile' })
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(server.sent('taste.updateProfile')).toEqual([{ enabled: false }])
    // Honest about its reach: new chats, not the ones already open.
    expect(
      within(taste()).getByText(
        'Chats you start from now on get none of it, and agents cannot add to it. A chat that is already open keeps what it was told. Your notes stay here.',
      ),
    ).toBeTruthy()
    expect(
      within(taste()).getByText('New chats get none of this while the taste profile is off.'),
    ).toBeTruthy()
    expect(within(taste()).queryByText(/A new chat gets about/)).toBeNull()
    expect((await aboutYou()).value).toBe('Dark, quiet, flat controls.')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'))
    expect(server.sent('taste.updateProfile')).toEqual([{ enabled: false }, { enabled: true }])
  })

  it('keeps the switch usable when the file behind the profile is broken', async () => {
    const server = tasteServer({
      profile: { error: 'profile.md is larger than 512 KB. Shorten it in a text editor first.' },
      designs: { [SHOP]: { text: 'Teal on sand.' } },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    expect((await within(taste()).findByRole('alert')).textContent).toBe(
      'profile.md is larger than 512 KB. Shorten it in a text editor first.',
    )
    // No editor that could overwrite the file, but the switch and the project's notes.
    expect(screen.queryByLabelText(/^About you/)).toBeNull()
    expect((await designNotes()).value).toBe('Teal on sand.')
    const toggle = within(taste()).getByRole('switch', { name: 'Use taste profile' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'))
    expect(server.sent('taste.updateProfile')).toEqual([{ enabled: false }])
    expect(
      within(projectDesign()).getByText(
        'New chats get none of this while the taste profile is off.',
      ),
    ).toBeTruthy()
  })

  it('shows a fact an agent saved while the page is open', async () => {
    const server = tasteServer()
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await aboutYou()
    server.state.facts = [fact('a', 'Prefers dark UIs')]
    act(() => server.transport.emit('taste.changed', {}))
    expect(await within(taste()).findByText('Prefers dark UIs')).toBeTruthy()
  })

  it('does not let an older reply replace a newer one', async () => {
    const server = tasteServer({ profile: { facts: [fact('a', 'First')] } })
    render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await aboutYou()
    // Two refreshes; the second one answers first.
    server.state.hold.add('taste.profile')
    act(() => server.transport.emit('taste.changed', {}))
    act(() => server.transport.emit('taste.changed', {}))
    await waitFor(() => expect(server.state.held).toHaveLength(2))
    const [older, newer] = server.state.held.splice(0)
    server.state.facts = [fact('b', 'Newest')]
    await act(async () => {
      newer!.resolve()
      await Promise.resolve()
    })
    expect(await within(taste()).findByText('Newest')).toBeTruthy()
    // The older request now reads a state the test moves back, as a slow reply would carry.
    server.state.facts = [fact('a', 'First')]
    await act(async () => {
      older!.resolve()
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(within(taste()).getByText('Newest')).toBeTruthy()
    expect(within(taste()).queryByText('First')).toBeNull()
  })

  it('shows the error when the profile cannot be reached', async () => {
    const server = tasteServer({ fail: { 'taste.profile': 'The server did not answer.' } })
    render(<TasteProfileSettings transport={server.transport} projects={PROJECTS} />)
    expect((await screen.findByRole('alert')).textContent).toBe('The server did not answer.')
    expect(screen.queryByLabelText(/^About you/)).toBeNull()
    // The project part waits for the profile: one failure, not two.
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(server.sent('taste.project')).toEqual([])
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

  it('leaves nothing, and asks once, when the server is from before the feature', async () => {
    const asked: string[] = []
    const view = render(
      <TasteProfileSettings
        transport={answering((method) => {
          asked.push(method)
          return Promise.reject(new Error(`unknown method: ${method}`))
        })}
        projects={PROJECTS}
        projectPath={SHOP}
      />,
    )
    await waitFor(() => expect(view.container.textContent).toBe(''))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(asked).toEqual(['taste.profile'])
  })

  it('shows the feature once a server that knows it is connected', async () => {
    const server = tasteServer({
      profile: { text: 'Dark.' },
      fail: { 'taste.profile': 'unknown method: taste.profile' },
    })
    const view = render(<TasteProfileSettings transport={server.transport} projects={[]} />)
    await waitFor(() => expect(server.sent('taste.profile')).toHaveLength(1))
    await waitFor(() => expect(view.container.textContent).toBe(''))
    server.state.fail = {}
    act(() => server.transport.emitState('open'))
    expect((await aboutYou()).value).toBe('Dark.')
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
    expect((await screen.findByRole('alert')).textContent).toBe('socket closed')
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
        'A new chat in this project gets about 8 words of this, saved facts included.',
      ),
    ).toBeTruthy()

    fireEvent.click(within(region).getByRole('combobox', { name: 'Project' }))
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      'Shop',
      'admin',
    ])
  })

  it('tells two projects of the same name apart by where they are', async () => {
    const first = 'C:\\clients\\acme\\shop'
    const second = 'C:\\clients\\zenith\\shop'
    const server = tasteServer({
      designs: { [first]: { text: 'Acme red.' }, [second]: { text: 'Zenith blue.' } },
    })
    render(
      <TasteProfileSettings
        transport={server.transport}
        projects={[{ path: first }, { path: second }, { path: ADMIN }]}
        projectPath={first}
      />,
    )
    expect((await designNotes()).value).toBe('Acme red.')
    const select = within(projectDesign()).getByRole('combobox', { name: 'Project' })
    expect(select.textContent).toBe(`shop · ${first}`)
    fireEvent.click(select)
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      `shop · ${first}`,
      `shop · ${second}`,
      'admin',
    ])
    fireEvent.click(screen.getByRole('option', { name: `shop · ${second}` }))
    await waitFor(async () => expect((await designNotes()).value).toBe('Zenith blue.'))
  })

  it('starts on the first project when none is in use, and switches to another', async () => {
    const server = tasteServer({
      designs: { [SHOP]: { text: 'Teal on sand.' }, [ADMIN]: { text: 'Dense tables.' } },
    })
    render(<TasteProfileSettings transport={server.transport} projects={PROJECTS} />)
    expect((await designNotes()).value).toBe('Teal on sand.')
    chooseProject('admin')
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

  it('keeps an unsaved draft per project across a switch, and sends it to its own project', async () => {
    const server = tasteServer({
      designs: { [SHOP]: { text: 'Teal on sand.' }, [ADMIN]: { text: 'Dense tables.' } },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    fireEvent.change(await designNotes(), { target: { value: 'Teal on sand. And coral.' } })
    chooseProject('admin')
    await waitFor(async () => expect((await designNotes()).value).toBe('Dense tables.'))
    expect(save(projectDesign()).hasAttribute('disabled')).toBe(true)
    fireEvent.change(await designNotes(), { target: { value: 'Dense tables, zebra rows.' } })
    chooseProject('Shop')
    await waitFor(async () => expect((await designNotes()).value).toBe('Teal on sand. And coral.'))
    fireEvent.click(save(projectDesign()))
    await waitFor(() =>
      expect(server.sent('taste.updateProject')).toEqual([
        { projectPath: SHOP, text: 'Teal on sand. And coral.' },
      ]),
    )
    chooseProject('admin')
    await waitFor(async () => expect((await designNotes()).value).toBe('Dense tables, zebra rows.'))
    expect(server.state.designs.get(ADMIN)?.text).toBe('Dense tables.')
  })

  it('keeps unsaved drafts when Settings moves to another tab and back, and when a project goes', async () => {
    const server = tasteServer({
      profile: { text: 'Dark.' },
      designs: { [SHOP]: { text: 'Teal on sand.' } },
    })
    const page = (projects: TasteProject[]) => (
      <TasteProfileSettings transport={server.transport} projects={projects} projectPath={SHOP} />
    )
    const first = render(page(PROJECTS))
    fireEvent.change(await aboutYou(), { target: { value: 'Dark. Quiet.' } })
    fireEvent.change(await designNotes(), { target: { value: 'Teal on sand. Coral.' } })
    // Another tab: the page is gone.
    first.unmount()
    const second = render(page(PROJECTS))
    expect((await aboutYou()).value).toBe('Dark. Quiet.')
    expect((await designNotes()).value).toBe('Teal on sand. Coral.')
    expect(save(taste()).hasAttribute('disabled')).toBe(false)
    // The project is removed while its draft is open: the other project is shown, nothing is sent.
    second.rerender(page(PROJECTS.filter((project) => project.path !== SHOP)))
    await waitFor(async () => expect((await designNotes()).value).toBe(''))
    expect(within(projectDesign()).getByRole('combobox', { name: 'Project' }).textContent).toBe(
      'admin',
    )
    second.rerender(page(PROJECTS))
    await waitFor(async () => expect((await designNotes()).value).toBe('Teal on sand. Coral.'))
    expect(server.sent('taste.updateProject')).toEqual([])
    expect(server.sent('taste.updateProfile')).toEqual([])
  })

  it.each(['the save answers first', 'the other project loads first'])(
    'keeps the project on screen editable when a save for the one before answers late (%s)',
    async (order) => {
      const server = tasteServer({
        designs: { [SHOP]: { text: 'Teal on sand.' }, [ADMIN]: { text: 'Dense tables.' } },
      })
      render(
        <TasteProfileSettings
          transport={server.transport}
          projects={PROJECTS}
          projectPath={SHOP}
        />,
      )
      fireEvent.change(await designNotes(), { target: { value: 'Teal and coral.' } })
      server.state.hold.add('taste.updateProject')
      server.state.hold.add('taste.project')
      fireEvent.click(save(projectDesign()))
      await waitFor(() => expect(server.state.held).toHaveLength(1))
      chooseProject('admin')
      await waitFor(() => expect(server.state.held).toHaveLength(2))
      if (order === 'the save answers first') {
        await server.release('taste.updateProject', SHOP)
        await server.release('taste.project', ADMIN)
      } else {
        await server.release('taste.project', ADMIN)
        await server.release('taste.updateProject', SHOP)
      }
      // Admin is shown, with its own text, and can be edited; Shop got Shop's text.
      const field = await designNotes()
      expect(field.value).toBe('Dense tables.')
      expect(screen.queryByText('Loading design notes…')).toBeNull()
      expect(server.state.designs.get(SHOP)?.text).toBe('Teal and coral.')
      expect(server.state.designs.get(ADMIN)?.text).toBe('Dense tables.')
      fireEvent.change(field, { target: { value: 'Dense tables, zebra.' } })
      server.state.hold.clear()
      fireEvent.click(save(projectDesign()))
      await waitFor(() =>
        expect(server.state.designs.get(ADMIN)?.text).toBe('Dense tables, zebra.'),
      )
      expect(server.sent('taste.updateProject')).toEqual([
        { projectPath: SHOP, text: 'Teal and coral.' },
        { projectPath: ADMIN, text: 'Dense tables, zebra.' },
      ])
    },
  )

  it('does not show a late failure of one project against another', async () => {
    const server = tasteServer({
      designs: { [SHOP]: { text: 'Teal on sand.' }, [ADMIN]: { text: 'Dense tables.' } },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    fireEvent.change(await designNotes(), { target: { value: 'Teal and coral.' } })
    server.state.hold.add('taste.updateProject')
    fireEvent.click(save(projectDesign()))
    await waitFor(() => expect(server.state.held).toHaveLength(1))
    chooseProject('admin')
    await waitFor(async () => expect((await designNotes()).value).toBe('Dense tables.'))
    await server.release('taste.updateProject', SHOP, new Error('Could not write shop.md.'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('alert')).toBeNull()
    expect((await designNotes()).value).toBe('Dense tables.')
    // The draft that could not be saved is still Shop's.
    chooseProject('Shop')
    await waitFor(async () => expect((await designNotes()).value).toBe('Teal and coral.'))
  })

  it('shows why a project’s file cannot be used, and no editor that would overwrite it', async () => {
    const server = tasteServer({
      designs: { [SHOP]: { error: 'shop-0123456789abcdef.md is not a file.' } },
    })
    render(
      <TasteProfileSettings transport={server.transport} projects={PROJECTS} projectPath={SHOP} />,
    )
    await aboutYou()
    expect((await within(projectDesign()).findByRole('alert')).textContent).toBe(
      'shop-0123456789abcdef.md is not a file.',
    )
    expect(screen.queryByLabelText(/^Design notes/)).toBeNull()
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
    expect(
      within(projectDesign()).getByText(
        'New chats get none of this while the taste profile is off.',
      ),
    ).toBeTruthy()
    expect(within(projectDesign()).queryByText(/A new chat in this project/)).toBeNull()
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
  // Expected values written out, not computed by the code under test.
  const english = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' })
  const sameAs = (date: string, expected: Date) =>
    expect(factDay(date)).toBe(
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(expected),
    )

  it('shows the day that was saved, in the local calendar', () => {
    expect(english.format(new Date(2026, 11, 4))).toBe('4 Dec 2026')
    sameAs('2026-12-04', new Date(2026, 11, 4))
    sameAs('2024-02-29', new Date(2024, 1, 29))
    // Not the day before or after, whatever the time zone.
    expect(factDay('2026-12-04')).not.toBe(factDay('2026-12-03'))
    expect(factDay('2026-12-04')).not.toBe(factDay('2026-12-05'))
    expect(factDay('2026-12-04')).toMatch(/2026/)
    expect(factDay('2026-01-01')).toMatch(/2026/)
    expect(factDay('2026-12-31')).toMatch(/2026/)
  })

  it('shows a value that is not a real day as it is, not as another day', () => {
    for (const odd of ['someday', '2026-02-31', '2026-13-01', '2026-00-10', '2025-02-29', '']) {
      expect(factDay(odd), odd).toBe(odd)
    }
  })

  it('does not move an early year into the twentieth century', () => {
    expect(factDay('0099-06-15')).not.toMatch(/1999/)
    expect(factDay('0099-06-15')).toMatch(/99/)
  })
})
