import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { Store } from './store.js'

describe('agent note settings', () => {
  it('has reply first on until the user turns it off', () => {
    const store = new Store(':memory:')
    expect(store.agentNoteSettings()).toEqual({ replyFirst: true })
    expect(store.updateAgentNoteSettings({ replyFirst: false })).toEqual({ replyFirst: false })
    expect(store.updateAgentNoteSettings({})).toEqual({ replyFirst: false })
    expect(store.updateAgentNoteSettings({ replyFirst: true })).toEqual({ replyFirst: true })
  })

  it('keeps the answer after the app restarts', () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'harness-agent-notes-'))
    const file = path.join(folder, 'state.db')
    try {
      const first = new Store(file)
      first.updateAgentNoteSettings({ replyFirst: false })
      first.close()
      const second = new Store(file)
      expect(second.agentNoteSettings()).toEqual({ replyFirst: false })
      second.close()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
