// @vitest-environment happy-dom
// Escape stops the agent, and only when nothing else on the page used the key; Ctrl+F opens the
// chat's find from wherever a chat that was just opened leaves the focus.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const heard = vi.hoisted(() => new Set<(message: unknown) => void>())
const sent = vi.hoisted(() => [] as { type: string }[])

vi.mock('../host', async (original) => ({
  ...(await original<typeof import('../host')>()),
  host: {
    available: true,
    engine: false,
    demo: false,
    send: (message: { type: string }) => sent.push(message),
    on: (listener: (message: unknown) => void) => {
      heard.add(listener)
      return () => heard.delete(listener)
    },
  },
}))
// The chat box with what these keys meet in it: its field and the effort slider.
vi.mock('../Composer', async () => {
  const { EffortPicker } = await import('../pages/EffortPicker')
  return {
    Composer: () => (
      <div className="yl-chat">
        <div className="yl-chat__field" contentEditable suppressContentEditableWarning id="box" />
        <div className="nd-model">
          <EffortPicker levels={['Low', 'High']} value={1} onChange={() => {}} version="" />
        </div>
      </div>
    ),
  }
})
vi.mock('../Tip', () => ({ Tip: () => null }))
vi.mock('../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./ErrorActions', () => ({ ContinueRow: () => null }))
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
// happy-dom has no Web Animations: one that is over at once.
const proto = Element.prototype as unknown as Record<string, unknown>
proto['getAnimations'] ??= () => []
proto['animate'] ??= () => {
  const animation = {
    finished: Promise.resolve(),
    cancel: () => {},
    finish: () => {},
    addEventListener: () => {},
    onfinish: null as (() => void) | null,
  }
  setTimeout(() => animation.onfinish?.())
  return animation
}

const { ChatView } = await import('./ChatView')
const { Question } = await import('./items')

const tell = (message: unknown) => act(async () => heard.forEach((listener) => listener(message)))
const settle = () => act(async () => new Promise((done) => setTimeout(done, 40)))
const stops = () => sent.filter((message) => message.type === 'chat.stop').length
const press = async (key: string, more: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more })
  await act(async () => {
    ;(document.activeElement ?? document.body).dispatchEvent(event)
  })
  return event
}
const find = () =>
  press('f', /Mac/.test(navigator.userAgent) ? { metaKey: true } : { ctrlKey: true })

const chat = (state: string, background?: object) => ({
  type: 'chat.list',
  chats: [
    {
      id: 'c1',
      title: 'A chat',
      cwd: '',
      agent: 'codex',
      created: 0,
      updated: 0,
      state,
      unread: false,
      ...(background ? { background } : {}),
    },
  ],
})
const step = (state: string) => ({
  id: 'run1',
  kind: 'tool',
  tool: 'run',
  state,
  title: 'Run',
  detail: 'pnpm test',
})
const question = (state: string) => ({
  id: 'q1',
  kind: 'question',
  state,
  questions: [{ question: 'Which one?', options: [{ label: 'This' }], multi: false }],
})

let root: Root

beforeEach(async () => {
  sent.length = 0
  // The window as the shell draws it: a sidebar row, the page with the chat, the right panel.
  document.body.innerHTML = `<div class="nd">
    <aside class="nd-rail"><button class="yl-crow__main" id="row">A chat</button></aside>
    <main class="nd-main"><div class="yl-page" data-on id="page"></div></main>
    <aside class="yl-panel"><button id="tool">Files</button></aside>
  </div>`
  await tell(chat('running'))
  await tell({
    type: 'chat.history',
    chat: 'c1',
    items: [{ id: 'u1', kind: 'user', at: 0, parts: [{ text: 'ask' }] }],
    info: { setup: {}, tasks: [] },
  })
  root = createRoot(document.getElementById('page')!)
  await act(async () =>
    root.render(
      <ChatView
        id="c1"
        onInfo={() => {}}
        onChanges={() => {}}
        onNew={() => {}}
        onFork={() => {}}
      />,
    ),
  )
  sent.length = 0
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
})

describe('Escape after the turn', () => {
  it('stops the helpers that go on, and nothing else', async () => {
    const goesOn = { agents: 0, commands: 1, since: 0, busy: true }
    await tell(chat('idle', goesOn))
    await press('Escape')
    expect(stops()).toBe(0)
    await tell(chat('idle', { ...goesOn, agents: 2 }))
    await press('Escape')
    expect(stops()).toBe(1)
  })
})

describe('Escape while the agent works', () => {
  it('that closes the effort slider stops nothing; the next one stops the agent', async () => {
    await act(async () => document.querySelector<HTMLElement>('.nd-effort-trigger')!.click())
    expect(document.activeElement?.className).toBe('nd-effort__track')
    await press('Escape')
    await settle()
    expect(document.querySelector('.nd-effort')).toBeNull()
    expect(stops()).toBe(0)
    document.getElementById('box')!.focus()
    await press('Escape')
    expect(stops()).toBe(1)
  })

  it('stops it with the focus nowhere, as a click into the text leaves it', async () => {
    ;(document.activeElement as HTMLElement | null)?.blur()
    const event = await press('Escape')
    expect(stops()).toBe(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('stops nothing while a menu, a sheet or a recording is there to take it', async () => {
    for (const html of [
      '<div class="yl-dd"></div>',
      '<dialog open></dialog>',
      '<div role="dialog" aria-modal="true"></div>',
    ]) {
      const up = document.createElement('div')
      up.innerHTML = html
      document.body.append(up)
      await press('Escape')
      up.remove()
    }
    const recording = document.createElement('div')
    recording.className = 'f-composer-voice'
    recording.dataset['state'] = 'recording'
    document.querySelector('.yl-chat')!.append(recording)
    document.getElementById('box')!.focus()
    await press('Escape')
    recording.remove()
    expect(stops()).toBe(0)
  })

  it('leaves the agent alone when something else on the page used the key', async () => {
    const use = (e: Event) => e.preventDefault()
    document.addEventListener('keydown', use)
    await press('Escape')
    document.removeEventListener('keydown', use)
    expect(stops()).toBe(0)
    // On a button outside the chat it is that button's place, not the chat's.
    document.getElementById('row')!.focus()
    await press('Escape')
    expect(stops()).toBe(0)
  })

  it('leaves the agent alone when a field elsewhere lets go of the focus on Escape', async () => {
    // As the Browser's address field in the right panel does: by the time the window hears the
    // key, the focus is nowhere.
    const field = document.createElement('input')
    field.addEventListener('keydown', () => field.blur())
    document.querySelector('.yl-panel')!.append(field)
    field.focus()
    await press('Escape')
    expect(document.activeElement).toBe(document.body)
    expect(stops()).toBe(0)
  })

  it('closes Find first after a click into the text; the next one stops the agent', async () => {
    const text = document.createElement('button')
    for (const click of [
      // Into plain text, then on something in it that takes the focus (a step's row).
      () => (document.activeElement as HTMLElement).blur(),
      () => {
        document.querySelector('.yl-thread__col')!.append(text)
        text.focus()
      },
    ]) {
      sent.length = 0
      document.getElementById('box')!.focus()
      await find()
      expect(document.activeElement?.className).toBe('yl-find__field')
      click()
      await press('Escape')
      await settle()
      expect(document.querySelector('.yl-find')).toBeNull()
      expect(stops()).toBe(0)
      await press('Escape')
      expect(stops()).toBe(1)
    }
    text.remove()
  })

  it('still stops the agent from the chat box with Find open', async () => {
    await find()
    document.getElementById('box')!.focus()
    await press('Escape')
    expect(stops()).toBe(1)
    expect(document.querySelector('.yl-find')).not.toBeNull()
  })
})

describe('an answered card that held the focus', () => {
  it('hands it to the chat box: Allow on a step, an answer to a question', async () => {
    for (const [make, name] of [
      [step, 'Allow'],
      [question, 'This'],
    ] as const) {
      await tell({
        type: 'chat.events',
        chat: 'c1',
        events: [{ item: make(make === step ? 'asking' : 'open') }],
      })
      const button = [...document.querySelectorAll<HTMLElement>('.yl-thread__col button')].find(
        (one) => one.textContent === name,
      )!
      await act(async () => button.focus())
      await tell({
        type: 'chat.events',
        chat: 'c1',
        events: [{ item: make(make === step ? 'running' : 'answered') }],
      })
      await settle()
      expect(document.activeElement?.id).toBe('box')
    }
  })

  it('moves nothing when the focus was somewhere else', async () => {
    await tell({ type: 'chat.events', chat: 'c1', events: [{ item: step('asking') }] })
    document.getElementById('row')!.focus()
    await tell({ type: 'chat.events', chat: 'c1', events: [{ item: step('running') }] })
    await settle()
    expect(document.activeElement?.id).toBe('row')
  })

  // The same card in the right panel: the side chat has a box of its own, a helper's view none.
  it.each([
    [
      'the side chat’s own box',
      '<div class="yl-side"><div></div><textarea class="yl-side__field" id="side"></textarea></div>',
    ],
    ['nothing in a helper’s view', '<div><div></div></div>'],
  ])('outside the chat it hands the focus to %s, never to the chat’s box', async (_, html) => {
    const panel = document.querySelector('.yl-panel')!
    panel.innerHTML = html
    const side = createRoot(panel.querySelector('div > div')!)
    const draw = (state: string) =>
      act(async () => side.render(<Question chat="s1" item={question(state) as never} />))
    await draw('open')
    await act(async () => panel.querySelector('button')!.focus())
    await draw('answered')
    await settle()
    expect(document.activeElement).toBe(document.getElementById('side') ?? document.body)
    await act(async () => side.unmount())
  })
})

describe('Ctrl+F', () => {
  it('opens the chat’s find from the sidebar row that was just clicked', async () => {
    document.getElementById('row')!.focus()
    await find()
    expect(document.querySelector('.yl-find')).not.toBeNull()
  })

  it('is left to the right panel, a sheet and a field typed into elsewhere', async () => {
    document.getElementById('tool')!.focus()
    await find()
    const field = document.createElement('input')
    document.querySelector('.nd-rail')!.append(field)
    field.focus()
    await find()
    const sheet = document.createElement('div')
    sheet.setAttribute('role', 'dialog')
    sheet.innerHTML = '<button>Done</button>'
    document.body.append(sheet)
    sheet.querySelector('button')!.focus()
    await find()
    expect(document.querySelector('.yl-find')).toBeNull()
  })
})
