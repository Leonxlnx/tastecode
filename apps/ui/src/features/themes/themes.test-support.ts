import type { ClientMessage, HostMessage } from '@yolren/contracts'
import { vi } from 'vitest'
import { DemoThemes } from '../../engine/lib/demo/demo-themes'

type Asked = Extract<ClientMessage, { type: `themes.${string}` }>

/** The window's line to a server that keeps themes in memory, in place of `../../host`. */
export function themesHost() {
  const listeners = new Set<(message: HostMessage) => void>()
  let kept = new DemoThemes(() => tell())
  const tell = () => {
    if (line.quiet) return
    const { available } = line
    const list = available ? kept.list().themes : []
    const message: HostMessage = {
      type: 'themes.state',
      themes: { known: true, available, list, folder: '/themes' },
    }
    for (const listener of listeners) listener(message)
  }
  const answer = (asked: Asked) => {
    if (asked.type === 'themes.save') return kept.save(asked.draft)
    if (asked.type === 'themes.duplicate')
      return kept.duplicate({ id: asked.theme, name: asked.name })
    if (asked.type === 'themes.delete') return kept.delete({ id: asked.theme })
    if (asked.type === 'themes.picture')
      return { picture: kept.picture({ id: asked.theme, name: asked.name }) }
    return {}
  }
  const request = vi.fn(async (make: (id: string) => Asked) => {
    try {
      return answer(make('1'))
    } catch (error) {
      return { error: (error as Error).message }
    }
  })
  const line = {
    /** The server has not said yet which themes there are. */
    quiet: false,
    /** One from before there were themes keeps none. */
    available: true,
    tell,
    /** What `vi.mock('../../host')` answers. */
    module: {
      host: {
        engine: true,
        send: (message: ClientMessage) => {
          if (message.type === 'themes.watch') queueMicrotask(tell)
        },
        on: (listener: (message: HostMessage) => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
      },
      request,
    },
    request,
    themes: () => kept,
    reset: () => {
      listeners.clear()
      request.mockClear()
      line.quiet = false
      line.available = true
      kept = new DemoThemes(() => tell())
    },
  }
  return line
}
