import type { ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'

type Page = ResultOf<'search.sessions'>

/** The link cannot retract a sent frame. Cancel the wait immediately and
 * discard its reply, including its cursor, if the person has moved on. */
export class SessionSearch {
  #cancel?: () => void
  #cursor?: string
  #query = ''
  #project?: string

  constructor(private readonly connection: Connection) {
    connection.status.subscribe(() => {
      if (connection.status.get().phase !== 'open') this.page('')
    })
  }

  page(query: string, projectPath?: string, more = false): Promise<Page | null> {
    this.#cancel?.()
    query = query.trim()
    // A reconnect forgets the place in the results. Asked for more then, start over: the screen
    // lists each chat once, and the first page brings a new cursor.
    const lost = this.#query !== query || this.#project !== projectPath
    if (!more || lost) this.#cursor = undefined
    this.#query = query
    this.#project = projectPath
    const cursor = this.#cursor
    const finished = more && !lost && !cursor
    if (!query || finished || this.connection.status.get().phase !== 'open') {
      return Promise.resolve(null)
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        async () => {
          try {
            const page = await this.connection.request('search.sessions', {
              query,
              projectPath,
              cursor,
              limit: 30,
            })
            if (this.#cancel !== cancel) return
            this.#cursor = page.nextCursor ?? undefined
            resolve(page)
          } catch (error) {
            if (this.#cancel === cancel) reject(error)
          } finally {
            if (this.#cancel === cancel) this.#cancel = undefined
          }
        },
        more ? 0 : 250,
      )
      const cancel = () => {
        clearTimeout(timer)
        this.#cancel = undefined
        resolve(null)
      }
      this.#cancel = cancel
    })
  }
}
