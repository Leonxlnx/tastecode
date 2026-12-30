// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface Chat {
  summary?: { state: string }
  data?: Record<string, unknown> & { items: Record<string, unknown>[] }
}
const store = vi.hoisted(() => ({
  chats: new Map<string, unknown>(),
  sent: [] as { chat: string | null; text: string; kind: unknown; pictures: unknown[] }[],
  /** The setup each of them went with. */
  by: [] as { agent: string; model: string; effort: string; mode: string }[],
  answered: [] as unknown[],
  gone: [] as string[],
  stopped: [] as string[],
}))
vi.mock('../../chat/store', () => ({
  sendMessage: (
    chat: string | null,
    parts: { text?: string; image?: unknown }[],
    setup: (typeof store.by)[number],
    ...rest: unknown[]
  ) => {
    store.by.push(setup)
    const pictures = parts.flatMap((one) => (one.image ? [one.image] : []))
    const text = parts.map((one) => one.text ?? '').join('')
    store.sent.push({ chat, text, kind: rest[2], pictures })
    return chat ?? `chat-${store.sent.length}`
  },
  chatNow: (id: string) => store.chats.get(id) ?? {},
  openChat: () => {},
  answerAsk: (...args: unknown[]) => void store.answered.push(args),
  deleteChat: (id: string) => void store.gone.push(id),
  stopChat: (id: string) => void store.stopped.push(id),
}))
const agents = vi.hoisted(() => {
  const agent = (id: string, models: [string, string][], images = true) => ({
    id,
    name: id,
    installed: true,
    active: 'own',
    chosen: 'own',
    accounts: [{ id: 'own', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
    can: { images },
    models: models.map(([model, name], nth) => ({
      id: model,
      name,
      efforts: ['low', 'medium', 'high'],
      default: nth === 0,
    })),
  })
  const all = [
    agent('claude-code', [
      ['opus', 'Opus'],
      ['haiku', 'Haiku'],
    ]),
    agent('codex', [['sol', 'Sol']], false),
  ]
  return { all, now: { known: true, complete: true, agents: all } }
})
vi.mock('../../agents', () => ({
  agentsNow: () => agents.now,
  useAgents: () => agents.now,
  logoFor: () => '',
}))
vi.mock('../drafts/kept', () => ({ keepDraft: () => {} }))
vi.mock('../answers/drafts', () => ({ takeAll: () => [] }))

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><g id="a"/></svg>'
const drawn = (id = 'a') => `Here.\n\n\`\`\`svg\n${SVG.replace('"a"', `"${id}"`)}\n\`\`\``

const chat = (id: string, one: Chat) => store.chats.set(id, one)
let turns = 0
const answers = (id: string, text: string, turn: Record<string, unknown> = {}) =>
  chat(id, {
    summary: { state: 'idle' },
    data: {
      loaded: true,
      items: [
        { kind: 'user' },
        { kind: 'text', text },
        { kind: 'turn', id: `turn-${turns++}`, state: 'done', ...turn },
      ],
    },
  })
const tick = () => vi.advanceTimersByTime(800)

const fresh = async () => {
  vi.resetModules()
  const [make, who, drawings, face, models, fixed] = await Promise.all([
    import('./make'),
    import('./who'),
    import('./drawings'),
    import('./face'),
    import('../../models'),
    import('../defaults/fixed'),
  ])
  return { ...make, ...who, ...drawings, ...face, ...models, ...fixed }
}

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers()
  store.chats.clear()
  for (const list of [store.sent, store.by, store.answered, store.gone, store.stopped])
    list.length = 0
  agents.now = { ...agents.now, agents: agents.all }
})
afterEach(() => void vi.useRealTimers())

describe('a drawing made by an agent', () => {
  it('is asked for in a chat nobody has to see, and stands there once it is done', async () => {
    const app = await fresh()
    const id = app.draw('a cat')
    expect(store.sent).toEqual([
      { chat: null, text: expect.stringContaining('I want a cat.'), kind: 'inline', pictures: [] },
    ])
    expect(app.face()).toMatchObject({ face: 'drawn', drawing: id })
    chat('chat-1', { summary: { state: 'running' }, data: { loaded: true, items: [] } })
    tick()
    expect(app.drawingOf(id)).toMatchObject({ state: 'drawing', svg: '' })
    answers('chat-1', drawn())
    tick()
    expect(app.drawingOf(id)).toMatchObject({ state: 'done', svg: expect.stringContaining('<svg') })
  })

  it('takes the wish with or without "I want" before it', async () => {
    const { wishOf } = await fresh()
    expect(wishOf('  I want a\ncat. ')).toBe('a cat')
    expect(wishOf('a cat')).toBe('a cat')
  })

  it('goes with the pictures to go by, and with them again when it is tried once more', async () => {
    const app = await fresh()
    const image = { name: 'cat.png', mime: 'image/png', data: 'AA==' }
    const id = app.draw('it like this', [{ id: 'one', url: 'blob:one', part: { image } }])
    expect(store.sent[0]).toMatchObject({ pictures: [image] })
    expect(store.sent[0]!.text).toMatch(/picture/i)
    expect(app.drawingOf(id)).toMatchObject({ pictures: 1 })
    answers('chat-1', '', { state: 'failed', error: 'Out of credit.' })
    tick()
    app.tryAgain(app.drawingOf(id)!)
    expect(store.sent.at(-1)).toMatchObject({ chat: null, pictures: [image] })
  })

  it('offers pictures unless its agent says that it can’t look at any', async () => {
    const app = await fresh()
    expect(app.seesPictures(app.whoIsAsked())).toBe(true)
    app.pickModel(app.modelKey('codex', 'sol'))
    expect(app.seesPictures(app.whoIsAsked())).toBe(false)
  })

  it('is asked of the model chosen for every new chat, until another one is chosen there', async () => {
    const app = await fresh()
    app.setFixed({ model: { key: app.modelKey('codex', 'sol'), name: 'Sol' } })
    expect(app.whoIsAsked()?.name).toBe('Sol')
    app.draw('a cat')
    expect(store.by.at(-1)).toMatchObject({ agent: 'codex', model: 'sol' })
    app.pickModel(app.modelKey('claude-code', 'haiku'))
    expect(app.whoIsAsked()?.name).toBe('Haiku')
  })

  // Turned by 13 letters, as the list itself (words-clean.ts).
  const bad = [...'cbea']
    .map((one) => String.fromCharCode(((one.charCodeAt(0) - 97 + 13) % 26) + 97))
    .join('')

  it('is never asked for with a word that has no place there', async () => {
    const app = await fresh()
    expect(app.mayAsk('a cat')).toBe(true)
    expect(app.mayAsk(`a ${bad} cat`)).toBe(false)
    app.draw(`a ${bad} cat`)
    expect(store.sent).toEqual([])
    expect(app.drawings()).toEqual([])
  })

  it('is not asked for again where its agent would rather not', async () => {
    const app = await fresh()
    const id = app.draw('a cat')
    answers('chat-1', 'NO DRAWING')
    tick()
    expect(app.drawingOf(id)).toMatchObject({
      state: 'failed',
      problem: 'Your agent would rather not draw that.',
    })
    expect(store.sent).toHaveLength(1)
  })

  it('may use nothing: what its agent asks for is turned down', async () => {
    const app = await fresh()
    app.draw('a cat')
    chat('chat-1', {
      summary: { state: 'waiting' },
      data: { loaded: true, items: [{ kind: 'tool', id: 'rm', state: 'asking' }] },
    })
    tick()
    expect(store.answered).toEqual([['chat-1', 'rm', false]])
  })

  it('goes back to its agent when it can’t be shown, twice, and then says so', async () => {
    const app = await fresh()
    const id = app.draw('a cat')
    for (const asked of [2, 3]) {
      answers('chat-1', 'No picture.')
      tick()
      expect(store.sent).toHaveLength(asked)
      expect(store.sent.at(-1)).toMatchObject({ chat: 'chat-1' })
      // The same answer is not looked at twice.
      tick()
      expect(store.sent).toHaveLength(asked)
    }
    answers('chat-1', 'No picture.')
    tick()
    expect(app.drawingOf(id)).toMatchObject({ state: 'failed' })
    expect(store.sent).toHaveLength(3)
  })

  it('says why its agent stopped', async () => {
    const app = await fresh()
    const id = app.draw('a cat')
    answers('chat-1', '', { state: 'failed', error: 'Out of credit.' })
    tick()
    expect(app.drawingOf(id)).toMatchObject({ state: 'failed', problem: 'Out of credit.' })
  })

  it('is still waited for after a restart', async () => {
    const id = (await fresh()).draw('a cat')
    const app = await fresh()
    answers('chat-1', drawn())
    app.watch()
    tick()
    expect(app.drawingOf(id)?.state).toBe('done')
  })
})

// "unsure what model is being used for creation".
describe('who draws', () => {
  const [OPUS, HAIKU, SOL] = ['claude-code:opus', 'claude-code:haiku', 'codex:sol']
  const last = () => ({ ...store.sent.at(-1), ...store.by.at(-1) })

  it('is who new chats start on until another one is chosen, and new chats keep theirs', async () => {
    const app = await fresh()
    app.rememberChatModel(HAIKU)
    expect(app.whoIsAsked()).toMatchObject({ id: HAIKU, name: 'Haiku' })
    app.pickModel(SOL)
    expect(app.whoIsAsked()).toMatchObject({ id: SOL, name: 'Sol' })
    expect(app.startModel()).toBe(HAIKU)
    // Also after a restart.
    const later = await fresh()
    const id = later.draw('a cat')
    expect(last()).toMatchObject({ agent: 'codex', model: 'sol', effort: 'medium', mode: 'ask' })
    expect(later.drawingOf(id)!.by).toEqual({ model: SOL, name: 'Sol' })
  })

  it('is nobody who can’t be asked: then it is who new chats start on again', async () => {
    const app = await fresh()
    app.pickModel(SOL)
    agents.now = { ...agents.now, agents: agents.all.slice(0, 1) }
    expect(app.whoIsAsked()).toMatchObject({ id: OPUS })
    agents.now = { ...agents.now, agents: [] }
    expect(app.whoIsAsked()).toBeUndefined()
  })

  it('goes on with a drawing in its chat, on the model that is chosen now', async () => {
    const app = await fresh()
    const id = app.draw('a cat')
    answers('chat-1', drawn())
    tick()
    app.pickModel(HAIKU)
    app.redraw(app.drawingOf(id)!, 'a hat on it')
    expect(last()).toMatchObject({ chat: 'chat-1', agent: 'claude-code', model: 'haiku' })
    expect(app.drawingOf(id)).toMatchObject({ by: { name: 'Haiku' }, chat: 'chat-1' })
  })

  it('gets the drawing in hand where it is another agent than the one that made it', async () => {
    const app = await fresh()
    const id = app.draw('a cat')
    answers('chat-1', drawn())
    tick()
    app.pickModel(SOL)
    app.redraw(app.drawingOf(id)!, 'a hat on it')
    expect(last()).toMatchObject({ chat: null, kind: 'inline', agent: 'codex' })
    expect(store.sent.at(-1)!.text).toMatch(/<svg[\s\S]*I want a hat on it/)
    expect(store.gone).toEqual(['chat-1'])
    expect(app.drawingOf(id)).toMatchObject({
      ...{ state: 'drawing', change: 'a hat on it', chat: 'chat-2', by: { name: 'Sol' } },
      svg: expect.stringContaining('<svg'),
    })
    answers('chat-2', drawn('hat'))
    tick()
    expect(app.drawingOf(id)).toMatchObject({ state: 'done', change: undefined })
  })

  it('is told itself what is wrong with its drawing, also where another one was chosen since', async () => {
    const app = await fresh()
    app.draw('a cat')
    app.pickModel(SOL)
    answers('chat-1', 'No picture.')
    tick()
    expect(last()).toMatchObject({ chat: 'chat-1', agent: 'claude-code', model: 'opus' })
  })
})

describe('one that is there', () => {
  const done = async () => {
    const app = await fresh()
    app.setFace({ face: 'braces' })
    const id = app.draw('a cat')
    answers('chat-1', drawn())
    tick()
    return { app, id, one: () => app.drawingOf(id)! }
  }

  it('is changed in its own chat, stays until then, and can be had back', async () => {
    const { app, one } = await done()
    app.redraw(one(), 'a hat on it')
    expect(store.sent.at(-1)).toMatchObject({ chat: 'chat-1' })
    expect(one()).toMatchObject({ state: 'drawing', svg: expect.stringContaining('"a"') })
    answers('chat-1', drawn('hat'))
    tick()
    expect(one().svg).toContain('"hat"')
    app.takeBack(one())
    expect(one().svg).toContain('"a"')
    expect(one().was).toBeUndefined()
  })

  it('is changed in a new chat, drawing in hand, where its own was deleted', async () => {
    const { app, one } = await done()
    app.redraw(one(), 'a hat on it')
    chat('chat-1', { data: { missing: true, items: [] } })
    tick()
    expect(store.sent.at(-1)).toMatchObject({ chat: null, kind: 'inline' })
    expect(store.sent.at(-1)!.text).toContain('<svg')
    expect(one()).toMatchObject({ state: 'drawing', chat: 'chat-3' })
    answers('chat-3', drawn('hat'))
    tick()
    expect(one()).toMatchObject({ state: 'done', svg: expect.stringContaining('"hat"') })
  })

  it('stays as it is when a change is stopped', async () => {
    const { app, one } = await done()
    app.redraw(one(), 'a hat on it')
    app.stopDrawing(one())
    expect(store.stopped).toEqual(['chat-1'])
    expect(one()).toMatchObject({ state: 'done', svg: expect.stringContaining('"a"') })
  })

  it('leaves the face that stood there before when it is deleted, with its chat', async () => {
    const { app, id, one } = await done()
    app.removeDrawing(one())
    expect(app.drawingOf(id)).toBeUndefined()
    expect(app.face()).toMatchObject({ face: 'braces', drawing: '' })
    expect(store.gone).toEqual(['chat-1'])
  })

  it('makes room for a new one when there are too many, but never one being made', async () => {
    const { app, id } = await done()
    const first = app.draw('the first of the new')
    for (let i = 0; i < app.MOST_DRAWINGS - 1; i++) app.draw(`one more ${i}`)
    expect(app.drawings()).toHaveLength(app.MOST_DRAWINGS)
    expect(app.drawingOf(id)).toBeUndefined()
    expect(store.gone).toEqual(['chat-1'])
    expect(app.drawingOf(first)).toBeDefined()
  })
})
