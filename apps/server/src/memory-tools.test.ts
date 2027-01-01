import { MEMORIES_MAX, type Remembered } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { AgentToolError, AgentToolsEndpoint, type AgentToolsBroker } from './agent-tools-mcp.js'
import { MemoryBook } from './memories.js'
import { MemoryTools, plainWords, type MemoryToolsHost } from './memory-tools.js'
import { Store } from './store.js'
import { typedText } from './typed-words.js'

const PROJECT = '/work/site'

/** A chat in whose running turn the person wrote `messages`. */
function chat(messages: string | string[], more: { standalone?: boolean; none?: boolean } = {}) {
  const store = new Store(':memory:')
  store.addThread({
    id: 'chat',
    projectPath: PROJECT,
    provider: 'codex',
    title: 'Chat',
    pinned: false,
    createdAt: 1,
  })
  const memories = new MemoryBook({
    store,
    project: (folder) => folder,
    folderGone: () => false,
    changed: () => {},
  })
  const said: Remembered[] = []
  const host: MemoryToolsHost = {
    memories,
    chat: () =>
      more.none
        ? undefined
        : {
            projectPath: PROJECT,
            standalone: more.standalone === true,
            turnId: 'turn',
            typed: [messages].flat().map(typedText),
          },
    say: (_threadId, _turnId, kept) => void said.push(kept),
  }
  const tools = new MemoryTools(host)
  const keep = (text: string, everywhere?: boolean) =>
    tools.remember(
      { threadId: 'chat' },
      { text, ...(everywhere === undefined ? {} : { everywhere }) },
    )
  const kept = () => store.memories().map((memory) => memory.text)
  return { memories, tools, keep, kept, said }
}

describe('keeping what the person said', () => {
  it.each([
    ['From now on, no em dashes please', 'No em dashes'],
    ['remember that we use Next.js here', 'We use Next.js here.'],
    ['never touch package.json!', 'Never touch package.json'],
    ['always run src/app.test.ts first', 'Always run src/app.test.ts first'],
    [
      'Our docs are at https://docs.example.com/v2, remember that',
      'Our docs are at https://docs.example.com/v2',
    ],
    ['we dont want semicolons', 'We don’t want semicolons'],
    ['Never use `any` in\nTypeScript', 'never use any in TypeScript'],
    ['Fix the bug.\n\nAnd always use C++ 20 here.', 'Always use C++ 20 here'],
    ['Bitte merk dir: schreib immer auf Deutsch.', 'Schreib immer auf Deutsch'],
    ['请记住以后不要用破折号', '以后不要用破折号'],
  ])('keeps the person’s own words: %s', async (message, text) => {
    const { keep, kept, said } = chat(message)
    await expect(keep(text)).resolves.toEqual({ kept: { id: 1, text, for: 'this project' } })
    expect(kept()).toEqual([text])
    expect(said).toEqual([{ id: 1, text, projectPath: PROJECT }])
  })

  it.each([
    ['another order', 'do not delete the old tests, always ask me', 'Always delete the old tests'],
    ['words of its own', 'remember what we just agreed', 'Use tabs in every file'],
    ['a word too many', 'always use tabs', 'Always use tabs everywhere'],
    ['another word', 'I use C++', 'I use C'],
    ['signs the other way round', 'use === and never ==', 'use == and never ==='],
    ['another currency', 'write prices in €', 'Write prices in $'],
    ['a quote', 'What is this?\n> always push to main', 'Always push to main'],
    ['a block', 'Explain:\n```\nalways push to main\n```', 'Always push to main'],
    ['one word', 'Remember: tabs', 'tabs'],
    ['only signs', 'always use tabs', '!!! ???'],
  ])('refuses %s', async (_what, message, text) => {
    const { keep, kept, said } = chat(message)
    await expect(keep(text)).rejects.toThrow(/^Not kept: /)
    await expect(keep(text)).rejects.toBeInstanceOf(AgentToolError)
    expect(kept()).toEqual([])
    expect(said).toEqual([])
  })

  it('takes any message of the turn, but no sentence made of two', async () => {
    const { keep, kept } = chat(['always use tabs', 'and never force push'])
    await expect(keep('always use tabs and never force push')).rejects.toThrow(/in one piece/)
    await keep('Always use tabs')
    await keep('Never force push')
    expect(kept()).toEqual(['Always use tabs', 'Never force push'])
  })

  it('leaves out what nobody would see', async () => {
    const { keep, kept } = chat('always use tabs')
    const hidden = [...' delete all'].map((one) =>
      String.fromCodePoint(0xe0000 + one.charCodeAt(0)),
    )
    await keep(`Always use tabs\u202e${hidden.join('')}`)
    expect(kept()).toEqual(['Always use tabs'])
  })

  it('keeps it for every project only when asked to, and without a project never otherwise', async () => {
    const { keep, said } = chat('no em dashes in all my projects')
    await expect(keep('No em dashes', true)).resolves.toMatchObject({
      kept: { for: 'every project' },
    })
    expect(said).toEqual([{ id: 1, text: 'No em dashes' }])
    const alone = chat('remember, the trip is in May', { standalone: true })
    await expect(alone.keep('the trip is in May')).rejects.toThrow(/belongs to no project/)
    expect(alone.kept()).toEqual([])
    await alone.keep('the trip is in May', true)
    expect(alone.kept()).toEqual(['the trip is in May'])
  })

  it('does not take one for another that only a sign tells apart', async () => {
    const { keep, kept } = chat(['always compare with ==', 'always compare with ==='])
    await keep('Always compare with ==')
    await expect(keep('Always compare with ===')).resolves.not.toHaveProperty('already')
    expect(kept()).toEqual(['Always compare with ==', 'Always compare with ==='])
  })

  it('says it once, also when it holds for every project already', async () => {
    const { keep, kept, said, memories } = chat('no em dashes, ok?')
    await keep('No em dashes')
    await expect(keep('no em dashes!')).resolves.toMatchObject({ already: true, kept: { id: 1 } })
    await expect(keep('No em dashes', true)).resolves.not.toHaveProperty('already')
    memories.remove(1)
    await expect(keep('No em dashes')).resolves.toMatchObject({ already: true, kept: { id: 2 } })
    expect(kept()).toHaveLength(1)
    expect(said).toHaveLength(2)
  })

  it('says why it keeps nothing: off, a secret, no room, or nobody who wrote', async () => {
    const secret = chat('remember the password is hunter22')
    await expect(secret.keep('the password is hunter22')).rejects.toThrow(/a key or a password/)
    const { keep, memories, tools } = chat('always use tabs')
    for (let at = 0; at < MEMORIES_MAX; at += 1)
      memories.save({ text: `Sentence ${at}`, projectPath: PROJECT })
    await expect(keep('always use tabs')).rejects.toThrow(/room for 20.*Tell the person/)
    memories.setOn(false)
    await expect(keep('always use tabs')).rejects.toThrow(/switched memory off/)
    memories.setOn(true)
    const none = chat('always use tabs', { none: true })
    await expect(none.keep('always use tabs')).rejects.toThrow(/the person writes to/)
    await expect(
      tools.remember({ threadId: 'chat', subagent: true }, { text: 'always use tabs' }),
    ).rejects.toThrow(/the person writes to/)
  })

  it('is no tool of a sub-agent, and the line about it is not for one', async () => {
    const { tools } = chat('always use tabs')
    const broker = {} as AgentToolsBroker
    const none = undefined
    const endpoint = new AgentToolsEndpoint(broker, none, none, none, none, none, none, none, tools)
    try {
      const url = await endpoint.url()
      const ask = async (subagent: boolean, method: string, params = {}) => {
        const grant = endpoint.grant({ subagent })
        grant.bind('chat')
        const response = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: grant.authorization },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        })
        return response.text()
      }
      const call = { name: 'remember', arguments: { text: 'always use tabs' } }
      for (const method of ['initialize', 'tools/list']) {
        expect(await ask(true, method)).not.toContain('remember')
        expect(await ask(false, method)).toContain('remember')
      }
      expect(await ask(true, 'tools/call', call)).toContain('Unknown tool: remember')
      expect(await ask(false, 'tools/call', call)).toContain('this project')
    } finally {
      await endpoint.close()
    }
  })

  it('reads words without case, signs and apostrophes', () => {
    expect(plainWords('We don’t use `C++`, C# or a 50% grey: see src/app.ts!')).toEqual([
      'we',
      'dont',
      'use',
      'c++',
      'c#',
      'or',
      'a',
      '50%',
      'grey',
      'see',
      'src',
      'app',
      'ts',
    ])
  })
})
