import { describe, expect, it } from 'vitest'
import { ChatImportScanSchema } from './chat-import.js'
import { channels, methods } from './protocol.js'

describe('chat import contracts', () => {
  it('reads a scan with a chat two sources saved', () => {
    const scan = ChatImportScanSchema.parse({
      sources: [{ id: 't3-code', name: 'T3 Code', state: 'ready' }],
      chats: [
        {
          id: 't3-code:thread-1',
          source: 't3-code',
          alsoIn: ['codex'],
          title: 'Fix the build',
          folder: '/work/site',
          provider: 'codex',
          createdAt: 1,
          updatedAt: 2,
          continuation: 'session',
          imported: false,
        },
      ],
      folders: [
        { path: '/work/site', name: 'site', label: '/work/site', isProject: false, missing: false },
      ],
    })
    expect(scan.chats[0]?.alsoIn).toEqual(['codex'])
    expect(scan.job).toBeUndefined()
  })

  it('takes chat ids and never a path to read', () => {
    const params = methods['chatImport.start'].params
    expect(params.safeParse({ chats: ['codex:session-1'] }).success).toBe(true)
    expect(params.safeParse({ chats: [] }).success).toBe(false)
    expect(params.safeParse({ workspace: 't3-code' }).success).toBe(true)
    expect(params.safeParse({ workspace: 'codex' }).success).toBe(false)
    expect(params.safeParse({ workspace: 't3-code', path: '/other' }).success).toBe(false)
    expect(params.parse({ chats: ['codex:session-1'], path: '/etc/passwd' })).toEqual({
      chats: ['codex:session-1'],
    })
  })

  it('reports progress on its own channel', () => {
    const job = { state: 'running', done: 1, total: 3, imported: 1, failed: 0, projects: [] }
    expect(channels['chatImport.progress'].parse(job)).toEqual(job)
  })

  it('names the chats an import could not read', () => {
    const job = {
      state: 'finished',
      done: 2,
      total: 2,
      imported: 1,
      failed: 1,
      projects: [],
      failedChats: [{ id: 'claude-code:broken', title: 'Broken session' }],
    }
    expect(channels['chatImport.progress'].parse(job)).toEqual(job)
  })

  it('stops an import with no parameters and says when it was stopped', () => {
    expect(methods['chatImport.stop'].params.parse({})).toEqual({})
    expect(methods['chatImport.stop'].result.parse(null)).toBeNull()
    const job = {
      state: 'finished',
      done: 2,
      total: 5,
      imported: 2,
      failed: 0,
      projects: [],
      stopped: true,
    }
    expect(channels['chatImport.progress'].parse(job)).toEqual(job)
  })
})
