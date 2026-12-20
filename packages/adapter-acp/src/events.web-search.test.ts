import type { Item } from '@harness/contracts'
import { describe, expect, it } from 'vitest'
import { Streamer } from './events.js'
import type { SessionUpdate } from './protocol.js'

/**
 * Grok's web searches. What a real turn stored (a Grok 4.7 chat of 20 Dec): a row whose text
 * was only "Web search:" when it started and when it completed, so the title Grok sent was
 * "Web search: " with an empty term. The fields that carry the query and the results are the
 * ones Grok's own client reads (grok.exe, xai-grok-pager acp/tracker.rs: `search_term`,
 * `query`, `/action/query`, `/action/sources`; the title formats "Web search: " and
 * `Web search: ".."`).
 */

const items = (streamer: Streamer, update: SessionUpdate): Item[] =>
  streamer
    .translate(update)
    .flatMap((event) =>
      event.type === 'item.started' || event.type === 'item.completed' ? [event.item] : [],
    )

describe('a Grok web search', () => {
  it('names the query and opens to it and its sources once the search answers', () => {
    const streamer = new Streamer('t1')
    const [started] = items(streamer, {
      sessionUpdate: 'tool_call',
      toolCallId: 'ws_1',
      title: 'Web search: ',
      kind: 'fetch',
      status: 'in_progress',
    })
    // Nothing known yet: the row says it searches the web, never a bare "Web search:".
    expect(started).toMatchObject({ type: 'tool_call', status: 'started', text: 'WebSearch' })

    const [completed] = items(streamer, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ws_1',
      status: 'completed',
      rawOutput: {
        action: {
          type: 'search',
          query: 'Node.js LTS version',
          sources: [
            { type: 'url', url: 'https://nodejs.org/en/about/previous-releases' },
            {
              type: 'url',
              url: 'https://endoflife.date/nodejs',
              title: 'Node.js | endoflife.date',
            },
          ],
        },
      },
    })
    expect(completed).toMatchObject({ id: started!.id, status: 'completed' })
    expect(completed!.text).toBe(
      [
        'WebSearch',
        '{"query":"Node.js LTS version"}',
        'https://nodejs.org/en/about/previous-releases',
        'Node.js | endoflife.date - https://endoflife.date/nodejs',
      ].join('\n'),
    )
  })

  it('takes the term from the input, and keeps it when the completion repeats nothing', () => {
    const streamer = new Streamer('t1')
    const [started] = items(streamer, {
      sessionUpdate: 'tool_call',
      toolCallId: 'ws_2',
      title: 'Web search: ',
      status: 'in_progress',
      rawInput: { search_term: 'node lts' },
    })
    expect(started!.text).toBe('WebSearch\n{"query":"node lts"}')
    const [completed] = items(streamer, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'ws_2',
      status: 'completed',
      content: [
        { type: 'content', content: { type: 'text', text: 'Node.js 24 is the active LTS.' } },
      ],
    })
    expect(completed!.text).toBe('WebSearch\n{"query":"node lts"}\nNode.js 24 is the active LTS.')
  })

  it('reads the query of the client tool from its quoted title', () => {
    const streamer = new Streamer('t1')
    const [started] = items(streamer, {
      sessionUpdate: 'tool_call',
      toolCallId: 'ws_3',
      title: 'Web search: "rust 2024 edition"',
      status: 'pending',
    })
    expect(started!.text).toBe('WebSearch\n{"query":"rust 2024 edition"}')
  })

  it('leaves every other tool call as it was', () => {
    const streamer = new Streamer('t1')
    const [started] = items(streamer, {
      sessionUpdate: 'tool_call',
      toolCallId: 'grep_1',
      title: 'Search for "needle"',
      kind: 'search',
      status: 'in_progress',
      rawOutput: { matches: 3 },
    })
    expect(started!.text).toBe('Search for "needle"')
  })
})
