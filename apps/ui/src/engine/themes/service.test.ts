import type { Theme } from '@harness/contracts'
import { SYNTAX_THEME } from '@harness/themes'
import type { HostMessage } from '@yolren/contracts'
import { beforeEach, describe, expect, it } from 'vitest'
import { createThemesService } from './service'

const theme = (id: string, name = id, version = '1'): Theme => ({
  ...SYNTAX_THEME,
  id,
  name,
  version,
})

let answers: Record<string, () => Promise<unknown>>
let asked: [string, unknown][]
let said: HostMessage[]
let push: (event: { changed: Theme[]; removed: string[] }) => void
let resync: () => void
let service: ReturnType<typeof createThemesService>

beforeEach(() => {
  answers = {
    'themes.list': async () => ({ themes: [theme('b'), theme('a')], folder: 'F' }),
  }
  asked = []
  said = []
  service = createThemesService({
    connection: {
      request: ((method: string, params: unknown) => {
        asked.push([method, params])
        return answers[method]!()
      }) as never,
      on: ((_channel: string, listener: typeof push) => {
        push = listener
        return () => undefined
      }) as never,
      onResync: ((listener: () => void) => {
        resync = listener
        return () => undefined
      }) as never,
    },
    emit: (message) => said.push(message),
  })
})
const settled = () => new Promise((done) => setTimeout(done, 0))
const list = () => {
  const last = said.findLast((message) => message.type === 'themes.state')
  return last?.type === 'themes.state' ? last.themes.list.map((one) => one.name) : undefined
}

describe('the window’s themes', () => {
  it('asks for nothing until something wants them, then once', async () => {
    push({ changed: [theme('x')], removed: [] })
    expect(asked).toEqual([])
    service.handle({ type: 'themes.watch' })
    service.handle({ type: 'themes.watch' })
    await settled()
    expect(asked.map(([method]) => method)).toEqual(['themes.list'])
    expect(list()).toEqual(['b', 'a'])
  })

  it('takes every push into the list', async () => {
    service.handle({ type: 'themes.watch' })
    await settled()
    push({ changed: [theme('c', 'Aa'), theme('b', 'b', '2')], removed: ['a'] })
    expect(list()).toEqual(['Aa', 'b'])
    resync()
    expect(asked).toHaveLength(2)
  })

  it('has a written theme in the list before it says it is written', async () => {
    service.handle({ type: 'themes.watch' })
    await settled()
    said = []
    answers['themes.save'] = async () => ({ theme: theme('new') })
    service.handle({ type: 'themes.save', id: '1', draft: { theme: { name: 'new' } } })
    await settled()
    expect(said.map((message) => message.type)).toEqual(['themes.state', 'themes.done'])
    expect(list()).toContain('new')
  })

  it('says why a write was refused, and that an older server has none', async () => {
    answers['themes.delete'] = async () => Promise.reject(new Error('It is in use.'))
    service.handle({ type: 'themes.delete', id: '1', theme: 'a' })
    await settled()
    expect(said).toEqual([{ type: 'themes.done', id: '1', error: 'It is in use.' }])
    answers['themes.list'] = async () => Promise.reject(new Error('Unknown method themes.list'))
    service.handle({ type: 'themes.watch' })
    await settled()
    expect(said.at(-1)).toMatchObject({ themes: { known: true, available: false, list: [] } })
  })
})
