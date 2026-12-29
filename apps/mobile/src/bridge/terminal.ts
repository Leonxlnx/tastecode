import { AppState } from 'react-native'
import type { ParamsOf, ResultOf } from '@harness/contracts'
import { TasteLink } from '../../modules/tastecode-link'
import { connection, pairing } from '../state/app'
import { TerminalReader } from '../state/terminal'
import type { AreaAction, AreaActions, AreaStart } from './areas'

let reader: TerminalReader | undefined
let generation = 0
let foreground = AppState.currentState !== 'background'

function field(action: AreaAction, key: string): string {
  const value = action[key]
  if (typeof value !== 'string' || !value) throw new Error('Missing terminal ' + key + '.')
  return value
}

function number(action: AreaAction, key: string, min = 1, max = 1000): number {
  const value = action[key]
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error('Invalid terminal ' + key + '.')
  return value
}

function live(action: AreaAction) {
  if (
    !foreground ||
    connection.status.get().phase !== 'open' ||
    action.generation !== generation ||
    field(action, 'owner') !== pairing.get()?.key
  )
    throw new Error('The link changed. Try again when the terminal is connected.')
}

function watching(action: AreaAction) {
  live(action)
  if (!reader || reader.token !== field(action, 'token') || reader.id !== field(action, 'id'))
    throw new Error('This terminal is no longer on screen.')
  return reader
}

// Connection.request queues an unsent frame even when native send fails between
// the open check and the write. Keystrokes must never join that reconnect queue.
let serial = 0
const waiting = new Map<string, (error?: string, value?: unknown) => void>()
let listener: ReturnType<typeof TasteLink.addListener> | undefined
function immediate<
  M extends
    | 'terminal.input'
    | 'terminal.watch'
    | 'terminal.run'
    | 'terminal.open'
    | 'terminal.resize'
    | 'terminal.close',
>(method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
  const id = 'terminal-' + ++serial
  return new Promise<ResultOf<M>>((resolve, reject) => {
    listener ??= TasteLink.addListener('onLinkFrames', ({ frames }) => {
      for (const raw of frames) {
        if (!raw.includes('"terminal-')) continue
        try {
          const frame = JSON.parse(raw)
          if (typeof frame.id === 'string')
            waiting.get(frame.id)?.(frame.error?.message, frame.result)
        } catch {
          /* The connection ignores malformed frames. */
        }
      }
    })
    const timer = setTimeout(() => finish('The computer did not confirm the request.'), 15000)
    function finish(error?: string, value?: unknown) {
      clearTimeout(timer)
      waiting.delete(id)
      if (!waiting.size) {
        listener?.remove()
        listener = undefined
      }
      if (error) reject(new Error(error))
      else resolve(value as ResultOf<M>)
    }
    waiting.set(id, finish)
    if (!TasteLink.send(JSON.stringify({ id, method, params })))
      finish('The link dropped. The request was not sent.')
  })
}

function scope(a: AreaAction) {
  return {
    projectPath: field(a, 'projectPath'),
    ...(a.threadId === undefined ? {} : { threadId: field(a, 'threadId') }),
  }
}

export const actions: AreaActions = {
  'terminal.list': (a) => {
    live(a)
    return connection.request('terminal.list', scope(a))
  },
  'terminal.scripts': (a) => {
    live(a)
    return connection.request('terminal.scripts', scope(a))
  },
  'terminal.open': (a) => {
    live(a)
    const size = { columns: number(a, 'columns'), rows: number(a, 'rows') }
    if (a.run !== undefined)
      return immediate('terminal.run', { ...scope(a), ...size, run: field(a, 'run') })
    const target =
      a.threadId === undefined
        ? { projectPath: field(a, 'projectPath') }
        : { threadId: field(a, 'threadId') }
    return immediate('terminal.open', { ...target, ...size, terminalKey: field(a, 'key') })
  },
  'terminal.watch': (a) => {
    live(a)
    const id = field(a, 'id'),
      token = field(a, 'token')
    reader?.stop()
    const params = { terminalId: id }
    reader = new TerminalReader(
      connection,
      id,
      token,
      () => immediate('terminal.watch', params),
      () => {
        TasteLink.send(
          JSON.stringify({ id: 'terminal-' + ++serial, method: 'terminal.unwatch', params }),
        )
      },
    )
  },
  'terminal.leave': (a) => {
    if (reader?.token === field(a, 'token')) {
      reader?.stop()
      reader = undefined
    }
  },
  'terminal.read': (a) => watching(a).read(number(a, 'offset', 0, Number.MAX_SAFE_INTEGER)),
  'terminal.input': (a) => {
    const data = field(a, 'data')
    if (data.length > 65536) throw new Error('Paste a smaller piece of text.')
    return immediate('terminal.input', { terminalId: watching(a).id, data })
  },
  'terminal.resize': (a) =>
    immediate('terminal.resize', {
      terminalId: watching(a).id,
      columns: number(a, 'columns'),
      rows: number(a, 'rows'),
    }),
  'terminal.close': (a) => immediate('terminal.close', { terminalId: watching(a).id }),
}

export const start: AreaStart = (update) => {
  const changed = (notify = false) => {
    reader?.stop(notify)
    reader = undefined
    for (const finish of waiting.values())
      finish('The link dropped. Check the terminal before typing again.')
    update('terminal', {
      generation: ++generation,
      online: foreground && connection.status.get().phase === 'open',
    })
  }
  connection.status.subscribe(changed)
  AppState.addEventListener('change', (state) => {
    const next = state !== 'background'
    if (foreground === next) return
    foreground = next
    changed(true)
  })
  changed()
}
