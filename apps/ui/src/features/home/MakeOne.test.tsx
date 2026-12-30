// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { Agent } from '@yolren/contracts'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const agent = (id: string, name: string, model: [string, string], images = true): Agent => ({
  id,
  name,
  installed: true,
  active: 'own',
  chosen: 'own',
  accounts: [{ id: 'own', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
  can: { images },
  models: [{ id: model[0], name: model[1], efforts: ['medium'], default: true }],
})
const roster = {
  known: true,
  complete: true,
  agents: [
    agent('claude-code', 'Claude Code', ['opus', 'Opus']),
    agent('codex', 'Codex', ['sol', 'Sol'], false),
  ],
}
let now = roster
vi.mock('../../agents', () => ({ useAgents: () => now, agentsNow: () => now, logoFor: () => '' }))
vi.mock('../agentset/fast', () => ({
  FastRow: () => null,
  fastTierOf: () => undefined,
  toggleFast: () => {},
}))
// It is drawn in a worker, which the test page lacks, too.
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
// Its light glides with the Web Animations API, which the test page lacks.
vi.mock('../../menu', () => ({ light: () => {} }))
const sent = vi.hoisted(() => [] as { agent: string }[])
vi.mock('../../chat/store', () => ({
  sendMessage: (_chat: unknown, _parts: unknown, setup: { agent: string }) => {
    sent.push(setup)
    return 'a chat'
  },
  chatNow: () => ({}),
  openChat: () => {},
  answerAsk: () => {},
  deleteChat: () => {},
  stopChat: () => {},
}))

const { DrawnOne, MakeOne, MAKE_FORM, NOTHING } = await import('./MakeOne')
const { drawings, dropDrawing } = await import('./drawings')
const { startModel } = await import('../../models')
type Asked = import('./MakeOne').Asked
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
beforeEach(() => {
  localStorage.clear()
  now = roster
  sent.length = 0
  host = document.createElement('div')
  host.className = 'nd'
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  for (const one of drawings()) dropDrawing(one.id)
  host.remove()
})

const $ = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const click = (el: HTMLElement) => act(async () => el.click())
const choose = async (provider: string, key: string) => {
  await click($('.f-who'))
  const agent = $(`[data-row="provider:${provider}"]`)
  if (agent.getAttribute('aria-expanded') === 'false') await click(agent)
  await click($(`[data-row="model:${key}"]`))
}

function Making({ first = NOTHING }: { first?: Asked }) {
  const [asked, setAsked] = useState(first)
  return <MakeOne asked={asked} onAsked={setAsked} onSent={() => {}} />
}
const make = (first?: Asked) =>
  act(async () => root.render(<Making {...(first ? { first } : {})} />))
const send = () => act(async () => $<HTMLFormElement>(`#${MAKE_FORM}`).requestSubmit())

// "I want" stood still while the field scrolled, on top of the third line's first words.
it('has "I want" in what scrolls, with the words that go on from it', async () => {
  await make({ ...NOTHING, text: 'a cat '.repeat(60) })
  expect($('textarea').parentElement).toBe($('.f-wish__field'))
  expect($('.f-wish__lead').parentElement).toBe($('.f-wish__field'))
  const css = readFileSync(
    path.join(import.meta.dirname, '../../styles/features/home-edit.css'),
    'utf8',
  )
  expect(css).toMatch(
    /\.f-wish__field \{\s*position: relative;\s*max-height: 2lh;\s*overflow-y: auto;/,
  )
  expect(css.match(/\.f-wish textarea \{([^}]*)\}/)![1]).not.toMatch(/max-height|overflow-y/)
})

describe('who draws', () => {
  it('stands in the box, is chosen there in the app’s own menu, and draws', async () => {
    await make({ ...NOTHING, text: 'a cat' })
    expect($('.f-who').textContent).toBe('Opus')
    expect($('.f-who').getAttribute('aria-label')).toBe('Model: Opus')
    await choose('codex', 'codex:sol')
    expect($('.f-who').textContent).toBe('Sol')
    // The caret is back in the wish, and a new chat starts on what it did.
    expect(document.activeElement).toBe($('textarea'))
    expect(startModel()).toBe('claude-code:opus')
    await send()
    expect(sent).toMatchObject([{ agent: 'codex', model: 'sol' }])
    expect(drawings()[0]!.by).toEqual({ model: 'codex:sol', name: 'Sol' })
  })

  it('says when it can’t look at the pictures that are there already', async () => {
    const one = { id: 'one', url: 'data:,', part: { image: { name: 'a', mime: 'b', data: 'c' } } }
    await make({ text: 'it like this', pictures: [one] })
    expect($('.f-wish__note')).toBeNull()
    await choose('codex', 'codex:sol')
    expect($('.f-wish__note').textContent).toBe(
      'Sol can’t look at pictures. It goes by your words.',
    )
    expect($('.f-shot').hasAttribute('data-off')).toBe(true)
  })

  it('has to be chosen first where nobody is there to be asked', async () => {
    now = { ...roster, agents: [] }
    await make({ ...NOTHING, text: 'a cat' })
    expect($('.f-who').textContent).toBe('Choose model')
    await send()
    expect(sent).toEqual([])
    expect($('.f-wish__note').textContent).toBe('Choose a model first.')
  })

  it('is named while it draws, and can be another one after it failed', async () => {
    const one = {
      ...{ id: 'one', wish: 'a cat', svg: '', chat: 'a chat' },
      by: { model: 'claude-code:opus', name: 'Opus' },
    }
    const show = (state: 'drawing' | 'failed') =>
      act(async () =>
        root.render(
          <DrawnOne
            one={{ ...one, state }}
            asked={NOTHING}
            onAsked={() => {}}
            onStopped={() => {}}
          />,
        ),
      )
    await show('drawing')
    expect($('.f-drawing__says').textContent).toBe('Drawing a cat with Opus')
    expect($('.f-who')).toBeNull()
    await show('failed')
    await choose('codex', 'codex:sol')
    await click($('.f-act[data-main]'))
    expect(sent).toMatchObject([{ agent: 'codex', model: 'sol' }])
  })
})
