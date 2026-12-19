import { describe, expect, it } from 'vitest'
import { toolRow } from './items'

// What the Claude adapter sends while a Write's text still streams (newFileDiff): the header
// of a new file and one empty hunk.
const streaming = (path: string) =>
  ['--- /dev/null', `+++ ${path ? `b/${path}` : '/dev/null'}`, '@@ -0,0 +0,0 @@'].join('\n')

describe('a file being written', () => {
  it('is a Write from its first moment, with nothing to open yet', () => {
    const early = toolRow(
      'w',
      {
        id: 'w',
        turnId: 't',
        type: 'file_change',
        status: 'started',
        createdAt: 0,
        path: '',
        text: streaming(''),
      },
      'E:/work/app',
    )
    expect(early).toMatchObject({ title: 'Write', state: 'running' })
    expect(early.hunks).toBeUndefined()
    const named = toolRow(
      'w',
      {
        id: 'w',
        turnId: 't',
        type: 'file_change',
        status: 'started',
        createdAt: 0,
        path: 'E:/work/app/index.html',
        text: streaming('E:/work/app/index.html'),
        linesAdded: 0,
        linesRemoved: 0,
      },
      'E:/work/app',
    )
    expect(named).toMatchObject({ title: 'Write', detail: 'index.html' })
    expect(named.hunks).toBeUndefined()
    expect(named.output).toBeUndefined()
  })

  it('is an Edit when the adapter sends no new-file header', () => {
    const row = toolRow(
      'e',
      {
        id: 'e',
        turnId: 't',
        type: 'file_change',
        status: 'started',
        createdAt: 0,
        path: 'E:/work/app/a.ts',
      },
      'E:/work/app',
    )
    expect(row).toMatchObject({ title: 'Edit', detail: 'a.ts' })
  })
})
