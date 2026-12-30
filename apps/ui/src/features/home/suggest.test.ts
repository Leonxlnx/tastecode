// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({
  chats: new Map<string, unknown>(),
  sent: [] as { text: string; setup: { agent: string }; kind: unknown }[],
  gone: [] as string[],
  stopped: [] as string[],
}))
vi.mock('../../chat/store', () => ({
  sendMessage: (
    _: null,
    parts: { text: string }[],
    setup: { agent: string },
    ...rest: unknown[]
  ) => {
    store.sent.push({ text: parts[0]!.text, setup, kind: rest[2] })
    return `chat-${store.sent.length}`
  },
  chatNow: (id: string) => store.chats.get(id) ?? {},
  openChat: () => {},
  answerAsk: () => {},
  deleteChat: (id: string) => void store.gone.push(id),
  stopChat: (id: string) => void store.stopped.push(id),
}))
vi.mock('../../agents', () => {
  const agent = {
    ...{ id: 'claude-code', name: 'Claude Code', installed: true, active: 'own', chosen: 'own' },
    accounts: [{ id: 'own', builtIn: true, signedIn: true, limits: [], standing: 'ready' }],
    models: [{ id: 'opus', name: 'Opus', efforts: ['medium'], default: true }],
  }
  const now = { known: true, complete: true, agents: [agent] }
  return { agentsNow: () => now, useAgents: () => now, logoFor: () => '' }
})
vi.mock('../drafts/kept', () => ({ keepDraft: () => {} }))
vi.mock('../answers/drafts', () => ({ takeAll: () => [] }))

const fresh = async () => {
  vi.resetModules()
  const [suggest, face] = await Promise.all([import('./suggest'), import('./face')])
  return { ...suggest, ...face }
}
const answers = (text: string, turn: Record<string, unknown> = {}) =>
  store.chats.set(`chat-${store.sent.length}`, {
    summary: { state: 'idle' },
    data: {
      loaded: true,
      items: [
        { kind: 'user' },
        { kind: 'text', text },
        { kind: 'turn', id: 'turn', state: 'done', ...turn },
      ],
    },
  })
const tick = () => vi.advanceTimersByTime(800)
const block = (...lines: string[]) => `\`\`\`text\n${lines.join('\n')}\n\`\`\``
// Turned by 13 letters, as the list itself (words-clean.ts).
const bad = [...'cbea']
  .map((one) => String.fromCharCode(((one.charCodeAt(0) - 97 + 13) % 26) + 97))
  .join('')

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  vi.useFakeTimers()
  store.chats.clear()
  for (const list of [store.sent, store.gone, store.stopped]) list.length = 0
})
afterEach(() => void vi.useRealTimers())

describe('the phrases in an answer', () => {
  it('are the lines of its block, without what an agent puts around them', async () => {
    const { phrasesFrom } = await fresh()
    expect(
      phrasesFrom(
        `Here you go:\n\n${block('1. dock gently.', '- “quiet orbit”', '', '**go on**')}`,
        [],
      ),
    ).toEqual(['dock gently', 'quiet orbit', 'go on'])
    expect(phrasesFrom('Here are a few:\n- dock gently\n- wait for it...\nHave fun', [])).toEqual([
      'dock gently',
      'wait for it...',
    ])
    expect(phrasesFrom('dock gently\nquiet orbit', [])).toEqual(['dock gently', 'quiet orbit'])
  })

  it('are none that are there, too long, more than one or have no place there', async () => {
    const { phrasesFrom, LONGEST_PHRASE } = await fresh()
    const long = 'x'.repeat(LONGEST_PHRASE)
    expect(
      phrasesFrom(
        block('Ship it!', long, `${long}y`, 'ready, set, go', `the ${bad} page`, 'go on', 'Go on'),
        ['ship it'],
      ),
    ).toEqual([long, 'go on'])
  })
})

describe('asking for some', () => {
  it('is done in a chat nobody has to see, and what comes is added to what is there', async () => {
    const app = await fresh()
    const onAdded = vi.fn<(nth: number) => void>()
    app.setFace({ face: 'braces', words: ['one', 'two'] })
    app.suggest('space', onAdded)
    expect(store.sent).toMatchObject([{ kind: 'inline', setup: { agent: 'claude-code' } }])
    expect(store.sent[0]!.text).toContain('5 short phrases')
    expect(store.sent[0]!.text).toContain('about space')
    expect(store.sent[0]!.text).toContain('"one", "two"')
    tick()
    expect(app.face().words).toEqual(['one', 'two'])
    answers(block('dock gently', 'two', 'quiet orbit'))
    tick()
    expect(app.face().words).toEqual(['one', 'two', 'dock gently', 'quiet orbit'])
    // The first new one is shown, and nothing is left behind.
    expect(onAdded).toHaveBeenCalledWith(2)
    expect(store.gone).toEqual(['chat-1'])
    tick()
    expect(app.face().words).toHaveLength(4)
  })

  it('goes on from the app’s own phrases, for as many as there is room for', async () => {
    const app = await fresh()
    app.suggest('', () => {})
    expect(store.sent[0]!.text).toContain('3 short phrases')
    expect(store.sent[0]!.text).not.toContain(', about')
    answers(block('a one', 'a two', 'a three', 'a four'))
    tick()
    expect(app.face().words).toEqual([...app.PHRASES, 'a one', 'a two', 'a three'])
    // Full: nobody is asked.
    app.suggest('', () => {})
    expect(store.sent).toHaveLength(1)
  })

  it('counts what was written or removed while it was at it', async () => {
    const app = await fresh()
    app.setFace({ words: ['one', 'two', 'three'] })
    app.suggest('', () => {})
    app.setFace({ words: ['one', 'dock gently'] })
    answers(block('dock gently', 'quiet orbit'))
    tick()
    expect(app.face().words).toEqual(['one', 'dock gently', 'quiet orbit'])
  })

  it('is stopped with nothing added, and is never done with a word that has no place there', async () => {
    const app = await fresh()
    app.suggest(`the ${bad} page`, () => {})
    expect(store.sent).toEqual([])
    app.suggest('', () => {})
    app.stopSuggesting()
    expect([store.stopped, store.gone]).toEqual([['chat-1'], ['chat-1']])
    answers(block('too late'))
    tick()
    expect(app.face().words).toEqual([])
  })

  it('leaves no chat behind where the window was opened again meanwhile', async () => {
    const app = await fresh()
    app.suggest('', () => {})
    app.tidySuggesting()
    expect(store.gone).toEqual([])
    const again = await fresh()
    again.tidySuggesting()
    again.tidySuggesting()
    expect(store.gone).toEqual(['chat-1'])
    app.stopSuggesting()
  })
})
