import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { DomainEvent } from '@harness/contracts'
import { DatabaseSync } from './sqlite.js'
import { Store } from './store.js'

let store: Store

const message = (text: string, role: 'assistant' | 'user' = 'assistant'): DomainEvent => ({
  type: 'item.completed',
  item: {
    id: `i-${role}-${text}`,
    turnId: 't1',
    type: 'message',
    role,
    status: 'completed',
    text,
    createdAt: 0,
  },
})

const said = (id = 'main', from = store) =>
  from.sidebarThreads().find((thread) => thread.id === id)?.lastSaid

beforeEach(() => {
  store = new Store(':memory:')
  store.addProject('/repo')
  store.addThread({ id: 'main', projectPath: '/repo', provider: 'claude-code', title: 'Main' })
})

afterEach(() => store.close())

describe('what a chat’s agent said last', () => {
  it('comes with the sidebar’s chats, as one plain line', () => {
    expect(said()).toBeUndefined()
    store.append('main', message('**Done.**\n\nThe bar is `56 px` from the edge.'))
    expect(said()).toBe('The bar is 56 px from the edge.')
    store.append('main', message('And now?', 'user'))
    expect(said()).toBe('The bar is 56 px from the edge.')
    store.append('main', message('It moved.'))
    expect(said()).toBe('It moved.')
  })

  it('is noted for a batch, and a text without words changes nothing', () => {
    store.appendBatchWithSerializedEvents([
      { threadId: 'main', event: message('First.') },
      { threadId: 'main', event: message('Second.') },
      { threadId: 'main', event: message('```\ncode\n```') },
    ])
    expect(said()).toBe('Second.')
  })

  it('leaves the list as it is while text streams in', () => {
    store.append('main', message('First.'))
    const list = store.sidebarThreads()
    store.append('main', { type: 'item.delta', itemId: 'x', turnId: 't1', text: 'more' })
    expect(store.sidebarThreads()).toBe(list)
  })

  it('is not kept for a chat the sidebar does not list', () => {
    store.addThread({
      id: 'child',
      projectPath: '/repo',
      provider: 'codex',
      title: 'Child',
      ephemeral: true,
      ownerThreadId: 'main',
    })
    store.append('child', message('private answer'))
    expect(said('child')).toBeUndefined()
  })

  it('is there after a restart, and a database from before it gets the column', () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), 'last-said-'))
    const file = path.join(folder, 'store.db')
    try {
      const first = new Store(file)
      first.addProject('/repo')
      first.addThread({ id: 'main', projectPath: '/repo', provider: 'codex', title: 'Main' })
      first.append('main', message('Kept.'))
      first.close()
      const second = new Store(file)
      expect(said('main', second)).toBe('Kept.')
      second.close()

      const raw = new DatabaseSync(file)
      raw.exec('ALTER TABLE threads DROP COLUMN last_said')
      raw.close()
      const third = new Store(file)
      expect(said('main', third)).toBeUndefined()
      third.append('main', message('New.'))
      expect(said('main', third)).toBe('New.')
      third.close()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})

describe('what an agent said last, after a restore', () => {
  it('goes back with the chat, and comes again when the restore is undone', () => {
    const first = store.append('main', message('First.'))
    store.append('main', message('Second.'))
    const token = store.saveRestoreUndo('main', first, 'before-second')
    expect(said()).toBe('First.')
    store.applyRestoreUndo('main', token)
    expect(said()).toBe('Second.')
  })

  it('is nothing when no message is left', () => {
    const asked = store.append('main', message('Hello?', 'user'))
    store.append('main', message('Hello.'))
    store.saveRestoreUndo('main', asked, 'before-hello')
    expect(said()).toBeUndefined()
  })
})
