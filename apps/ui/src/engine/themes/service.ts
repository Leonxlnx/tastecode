/**
 * The window's `themes.*` messages: the person's own themes, kept as files by TasteCode's server
 * (`themes.*` there) and kept live by its `themes.changed` push, which comes for an edit in any
 * editor as for one here. A server that predates themes answers the first read with an unknown
 * method: then there are none, and only the app's own look.
 */
import type { Theme } from '@harness/contracts'
import type { ClientMessage, ThemesState } from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'

export type ThemesClientMessage = Extract<ClientMessage, { type: `themes.${string}` }>

const words = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function createThemesService(deps: {
  connection: Pick<Connection, 'request' | 'on' | 'onResync'>
  emit: Emit
}): { handle(message: ThemesClientMessage): void } {
  const { connection, emit } = deps
  let state: ThemesState = { known: false, available: true, list: [] }
  let watching = false

  const say = (next: Partial<ThemesState>) => {
    state = { ...state, ...next }
    emit({ type: 'themes.state', themes: state })
  }
  const change = (changed: readonly Theme[], removed: readonly string[]) => {
    const gone = new Set([...removed, ...changed.map((theme) => theme.id)])
    say({
      list: [...state.list.filter((theme) => !gone.has(theme.id)), ...changed].toSorted((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1,
      ),
    })
  }

  const read = () => {
    connection.request('themes.list', {}).then(
      ({ themes, folder }) => say({ known: true, available: true, list: themes, folder }),
      (error: unknown) => {
        if (/unknown method|method not found/i.test(words(error)))
          say({ known: true, available: false, list: [] })
      },
    )
  }

  // Before the line is dialled: a push is only read for a channel someone listens to.
  connection.on('themes.changed', ({ changed, removed }) => {
    // One that comes before the first list is in that list.
    if (watching && state.known) change(changed, removed)
  })
  connection.onResync(() => {
    if (watching) read()
  })

  const answer = async (message: Exclude<ThemesClientMessage, { type: 'themes.watch' }>) => {
    switch (message.type) {
      case 'themes.save':
        return connection.request('themes.save', message.draft)
      case 'themes.duplicate':
        return connection.request('themes.duplicate', { id: message.theme, name: message.name })
      case 'themes.delete':
        return connection.request('themes.delete', { id: message.theme })
      case 'themes.picture':
        return {
          picture: await connection.request('themes.picture', {
            id: message.theme,
            name: message.name,
          }),
        }
    }
  }

  return {
    handle(message) {
      if (message.type === 'themes.watch') {
        if (state.known) say({})
        if (!watching) read()
        watching = true
        return
      }
      const { id } = message
      answer(message).then(
        (done) => {
          // In the list before the answer, so whoever wrote a theme can choose it at once.
          if ('theme' in done && state.known) change([done.theme], [])
          emit({ type: 'themes.done', id, ...done })
        },
        (error: unknown) => emit({ type: 'themes.done', id, error: words(error) }),
      )
    },
  }
}
