import { describe, expect, it } from 'vitest'
import { describe as describeCall, label, toolRow } from './items'

const CWD = 'C:/Users/someone/projects/site'

describe('rows in plain words', () => {
  it("names a file outside the chat's folder by its name alone", () => {
    const plan = 'C:\\Users\\someone\\.claude-account\\plans\\add-the-line-feed.md'
    expect(label(plan, CWD)).toBe('add-the-line-feed.md')
    expect(label('C:/Users/someone/projects/site/src/a.ts', CWD)).toBe('src/a.ts')
    expect(label('src/a.ts', CWD)).toBe('src/a.ts')
    const row = toolRow(
      'p',
      {
        id: 'p',
        turnId: 't',
        type: 'file_change',
        status: 'completed',
        createdAt: 0,
        path: plan,
        text: `--- /dev/null\n+++ b/${plan}\n@@ -0,0 +1,1 @@\n+# Plan`,
      },
      CWD,
    )
    expect(row).toMatchObject({ title: 'Write', detail: 'add-the-line-feed.md' })
    // The file itself keeps its whole path (it opens from there).
    expect(row.file?.path).toBe(plan)
  })

  it('reads a tool search by name and an agent question in words', () => {
    expect(describeCall('ToolSearch', { query: 'select:ExitPlanMode' }, CWD)).toMatchObject({
      title: 'Find tools',
      detail: 'Exit plan mode',
    })
    expect(describeCall('ToolSearch', { query: 'notebook jupyter' }, CWD).detail).toBe(
      'notebook jupyter',
    )
    expect(describeCall('AskUserQuestion', { questions: [] }, CWD)).toEqual({
      tool: 'other',
      title: 'Ask a question',
    })
  })
})

describe('a step no reader knew', () => {
  const unknown = (text?: string) =>
    toolRow(
      'e',
      {
        id: 'e',
        turnId: 't',
        type: 'unknown',
        status: 'completed',
        createdAt: 0,
        ...(text === undefined ? {} : { text }),
      },
      CWD,
    )

  it("reads as one plain line by what it calls itself, never as the agent's own record", () => {
    const record = { type: 'container_upload', file_id: 'file_011CNha8iCJcU1wXNR6q4V8w' }
    const row = unknown(JSON.stringify(record, null, 2))
    expect(row).toMatchObject({ kind: 'tool', tool: 'other', title: 'Container upload' })
    expect(JSON.stringify(row)).not.toContain('file_')
    expect(row.output).toBeUndefined()
    expect(unknown('{"type":"Extension","kind":"browser.open","id":"x"}')).toMatchObject({
      title: 'Extension',
      detail: 'Browser open',
    })
    // Shortened on its way here, and one with no name at all.
    expect(unknown('{"id":"1","type":"SomethingNew","data":"AAAA').title).toBe('Something new')
    expect(unknown('[1,2]')).toMatchObject({ title: 'Event' })
    expect(unknown('[1,2]').output).toBeUndefined()
  })

  it('keeps plain words: a line on the row, more of them inside', () => {
    expect(unknown('Compacted')).toMatchObject({ title: 'Event', detail: 'Compacted' })
    expect(unknown('Compacted').output).toBeUndefined()
    expect(unknown('one\ntwo')).toMatchObject({ detail: 'one …', output: 'one\ntwo' })
    expect(unknown()).toMatchObject({ title: 'Event' })
  })
})

describe('a web search row of any agent', () => {
  it('names the query and opens to what was found (the text the ACP adapter writes for Grok)', () => {
    const row = toolRow(
      'w',
      {
        id: 'w',
        turnId: 't',
        type: 'tool_call',
        status: 'completed',
        createdAt: 0,
        text: 'WebSearch\n{"query":"Node.js LTS version"}\nhttps://nodejs.org/en/about/previous-releases',
      },
      CWD,
    )
    expect(row).toMatchObject({
      title: 'Search the web',
      detail: 'Node.js LTS version',
      output: 'https://nodejs.org/en/about/previous-releases',
    })
  })
})
