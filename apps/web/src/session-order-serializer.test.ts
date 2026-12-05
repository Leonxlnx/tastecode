import { describe, expect, it } from 'vitest'
import {
  createSessionOrderSerializer,
  type SessionOrderProject,
} from './session-order-serializer.js'

const projects: SessionOrderProject[] = [
  { path: '/alpha', sessions: [{ id: 'a-1' }, { id: 'a-2' }] },
  { path: '/beta', sessions: [{ id: 'b-1' }] },
]

describe('session order serializer', () => {
  it('skips status-only structural copies', () => {
    const serialize = createSessionOrderSerializer()
    expect(serialize(projects)).toBe(JSON.stringify({ '/alpha': ['a-1', 'a-2'], '/beta': ['b-1'] }))

    const statusUpdate = [
      { ...projects[0]!, sessions: projects[0]!.sessions.map((session) => ({ ...session })) },
      projects[1]!,
    ]
    expect(serialize(statusUpdate)).toBeUndefined()
  })

  it('serializes additions, reorders, and removals', () => {
    const serialize = createSessionOrderSerializer()
    serialize(projects)

    const reordered = [
      { ...projects[0]!, sessions: [projects[0]!.sessions[1]!, projects[0]!.sessions[0]!] },
      projects[1]!,
    ]
    expect(serialize(reordered)).toBe(
      JSON.stringify({ '/alpha': ['a-2', 'a-1'], '/beta': ['b-1'] }),
    )

    expect(serialize([reordered[0]!])).toBe(JSON.stringify({ '/alpha': ['a-2', 'a-1'] }))
  })

  describe('with the record shared by two windows', () => {
    const alpha = projects[0]!
    const beta = { path: '/beta', sessions: [{ id: 'b-1' }, { id: 'b-2' }] }
    const reversed = <P extends SessionOrderProject>(project: P): P => ({
      ...project,
      sessions: [...project.sessions].reverse(),
    })
    /** Two windows: each has its own serializer and reads and writes one stored value. */
    const shared = () => {
      let stored: string | undefined
      const window = () => {
        const serialize = createSessionOrderSerializer()
        return (reordered: SessionOrderProject[]) => {
          const next = serialize(reordered, () => JSON.parse(stored ?? '{}'))
          if (next !== undefined) stored = next
          return next
        }
      }
      return { window, read: () => JSON.parse(stored ?? '{}') as Record<string, string[]> }
    }

    it('keeps the order another window saved for a different project', () => {
      const record = shared()
      const first = record.window()
      const second = record.window()

      first([reversed(alpha)])
      second([reversed(beta)])
      expect(record.read()).toEqual({ '/alpha': ['a-2', 'a-1'], '/beta': ['b-2', 'b-1'] })

      // A later edit of one project leaves the other window's project as stored.
      first([alpha])
      expect(record.read()).toEqual({ '/alpha': ['a-1', 'a-2'], '/beta': ['b-2', 'b-1'] })
    })

    it('lets the last window to reorder a project decide its order', () => {
      const record = shared()
      const first = record.window()
      const second = record.window()

      first([reversed(alpha)])
      second([alpha])
      expect(record.read()).toEqual({ '/alpha': ['a-1', 'a-2'] })
      // The first window changes another project: its older view of /alpha is not written again.
      first([reversed(alpha), reversed(beta)])
      expect(record.read()).toEqual({ '/alpha': ['a-1', 'a-2'], '/beta': ['b-2', 'b-1'] })
    })

    it('drops only the project that left this window', () => {
      const record = shared()
      const first = record.window()
      const second = record.window()
      first([reversed(alpha), reversed(beta)])
      second([{ path: '/gamma', sessions: [{ id: 'g-1' }] }])

      first([reversed(beta)])
      expect(record.read()).toEqual({ '/beta': ['b-2', 'b-1'], '/gamma': ['g-1'] })
    })

    it('still writes nothing for a status-only copy', () => {
      const record = shared()
      const first = record.window()
      first([alpha])
      expect(
        first([{ ...alpha, sessions: alpha.sessions.map((session) => ({ ...session })) }]),
      ).toBeUndefined()
    })

    it('keeps a stored project named like an object key', () => {
      const record = shared()
      const first = record.window()
      const second = record.window()
      first([{ path: '__proto__', sessions: [{ id: 'p-1' }] }])
      second([reversed(beta)])
      expect(Object.entries(record.read())).toEqual([
        ['__proto__', ['p-1']],
        ['/beta', ['b-2', 'b-1']],
      ])
    })
  })
})
