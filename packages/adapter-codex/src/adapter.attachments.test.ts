import type { ProviderHistorySession } from '@harness/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CodexAdapter } from './adapter.js'
import { splitAttachedFilePaths, withAttachedFilePaths } from '@harness/proc/attached-files'
import { codexTurnInput } from './attached-files.js'
import { FakeCodexRpc } from './fake-rpc.test-support.js'
import { userWords } from './history-items.js'
import { parseCodexHistory } from './history-transcript.js'
import { mapThreadItem } from './map-item.js'
import { previewTitle } from './state-index.js'

const proc = vi.hoisted(() => ({ rpc: undefined as FakeCodexRpc | undefined }))

vi.mock('@harness/proc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@harness/proc')>()),
  spawnCli: vi.fn(() => ({ pid: 1 })),
  StdioJsonRpc: class {
    constructor() {
      if (!proc.rpc) throw new Error('fake Codex RPC was not installed')
      return proc.rpc
    }
  },
}))

const adapters: CodexAdapter[] = []

afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()))
})

/** Models as codex-cli 0.180.0 lists them, cut to what a turn with a recording needs. */
const MODELS = [
  ['gpt-6.3', ['text', 'image', 'audio']],
  ['gpt-6.2', ['text', 'image']],
].map(([id, inputModalities]) => ({
  id,
  displayName: id,
  hidden: false,
  supportedReasoningEfforts: [],
  defaultReasoningEffort: null,
  serviceTiers: [],
  defaultServiceTier: null,
  isDefault: false,
  inputModalities,
}))

async function startedAdapter() {
  const rpc = new FakeCodexRpc((method) => {
    if (method === 'model/list') return { data: MODELS, nextCursor: null } as never
    if (method === 'thread/start') return { thread: { id: 'thread-1' }, model: 'gpt-6.3' }
    if (method === 'turn/start') return { turn: { id: 'turn-1' } }
    return {}
  })
  proc.rpc = rpc
  const adapter = new CodexAdapter()
  adapters.push(adapter)
  await adapter.start()
  await adapter.startThread('/project')
  return { adapter, rpc }
}

describe('Codex file attachments (S028)', () => {
  it('appends non-image file paths to prompt text, keeps supported images as localImage, and keeps app/plugin mentions', async () => {
    const { adapter, rpc } = await startedAdapter()
    const attachments = [
      '/Users/alice/Downloads/notes.md',
      '/Users/alice/Downloads/report.pdf',
      '/Users/alice/Downloads/photo.heic',
      '/Users/alice/Pictures/shot.png',
      'app://github/pull-request',
      'plugin://lint/check',
    ]

    await adapter.sendTurn('thread-1', 'read the attached files', attachments)
    const startParams = rpc.calls.find((call) => call.method === 'turn/start')?.params as {
      input: unknown[]
    }
    expect(startParams.input).toEqual([
      {
        type: 'text',
        text: withAttachedFilePaths('read the attached files', [
          '/Users/alice/Downloads/notes.md',
          '/Users/alice/Downloads/report.pdf',
          '/Users/alice/Downloads/photo.heic',
        ]),
        text_elements: [],
      },
      { type: 'localImage', path: '/Users/alice/Pictures/shot.png' },
      { type: 'mention', name: 'pull-request', path: 'app://github/pull-request' },
      { type: 'mention', name: 'check', path: 'plugin://lint/check' },
    ])

    // Same behavior when steering a running turn.
    await adapter.steer('thread-1', 'check this csv too', [
      '/Users/alice/Downloads/data.csv',
      '/Users/alice/Pictures/chart.webp',
    ])
    const steerParams = rpc.calls.find((call) => call.method === 'turn/steer')?.params as {
      input: unknown[]
    }
    expect(steerParams.input).toEqual([
      {
        type: 'text',
        text: withAttachedFilePaths('check this csv too', ['/Users/alice/Downloads/data.csv']),
        text_elements: [],
      },
      { type: 'localImage', path: '/Users/alice/Pictures/chart.webp' },
    ])
  })

  it('sends a voice message as sound to a model that hears, and as a file to one that does not', async () => {
    const { adapter, rpc } = await startedAdapter()
    const voice = '/data/attachments/1b2c-voice-message-3200ms.wav'
    const song = '/Users/alice/Music/song.wav'
    const inputs = (method: string) =>
      rpc.calls
        .filter((call) => call.method === method)
        .map((call) => (call.params as { input: unknown[] }).input)

    await adapter.sendTurn('thread-1', '', [voice, song])
    await adapter.steer('thread-1', 'and this', [voice])
    await adapter.sendTurn('thread-1', 'Listen', [voice], { model: 'gpt-6.2' })
    const sound = { type: 'localAudio', path: voice }
    expect(inputs('turn/start')).toEqual([
      [{ type: 'text', text: withAttachedFilePaths('', [song]), text_elements: [] }, sound],
      [{ type: 'text', text: withAttachedFilePaths('Listen', [voice]), text_elements: [] }],
    ])
    expect(inputs('turn/steer')).toEqual([
      [{ type: 'text', text: 'and this', text_elements: [] }, sound],
    ])
    // Read once, and only because a turn had a recording.
    expect(rpc.calls.filter((call) => call.method === 'model/list')).toHaveLength(1)
  })

  it('sends a non-empty prompt with the file path even when the user typed no words', () => {
    const input = codexTurnInput('', ['/Users/alice/Downloads/archive.zip'])
    expect(input).toEqual([
      {
        type: 'text',
        text: '\n\nAttached file paths:\n- "/Users/alice/Downloads/archive.zip"',
        text_elements: [],
      },
    ])
    expect(splitAttachedFilePaths(input[0]!.type === 'text' ? input[0]!.text : '')).toEqual({
      text: '',
      files: ['/Users/alice/Downloads/archive.zip'],
    })
  })

  it('unwraps attached file paths on live userMessage items, history replay, and preview titles', () => {
    const files = ['/Users/alice/Downloads/notes.md', 'C:\\Users\\alice\\report.pdf']
    const wireText = withAttachedFilePaths('read the attached file', files)

    // Live userMessage echo
    const mapped = mapThreadItem(
      {
        type: 'userMessage',
        id: 'u1',
        content: [{ type: 'text', text: wireText }],
      },
      { turnId: 'turn-1', status: 'completed', createdAt: 1_000 },
    )
    expect(mapped).toMatchObject({
      type: 'message',
      role: 'user',
      text: 'read the attached file',
      attachments: files,
    })

    // Direct userWords and IDE preamble combined
    expect(userWords(wireText)).toEqual({ text: 'read the attached file', files })
    expect(
      userWords(
        `# Files mentioned by the user:\n- /project/a.ts\n## My request for Codex:\n${wireText}`,
      ),
    ).toEqual({
      text: 'read the attached file',
      files: ['/project/a.ts', ...files],
    })

    // Preview title omits the attached file list
    expect(previewTitle(wireText)).toBe('read the attached file')

    // History transcript deduplicates response_item + event_msg and preserves clean text + attachments
    const session: ProviderHistorySession = {
      id: 'thread-1',
      workspacePath: '/project',
      title: 'Codex chat',
      createdAt: 1_000,
      updatedAt: 2_000,
      revision: '1',
      locator: '/tmp/rollout.jsonl',
    }
    const events = parseCodexHistory(
      [
        {
          index: 0,
          record: {
            type: 'event_msg',
            timestamp: '2026-12-24T12:00:00Z',
            payload: { type: 'task_started', turn_id: 'turn-1' },
          },
        },
        {
          index: 1,
          record: {
            type: 'event_msg',
            timestamp: '2026-12-24T12:00:00Z',
            payload: {
              type: 'user_message',
              message: wireText,
              local_images: ['/Users/alice/Pictures/shot.png'],
            },
          },
        },
        {
          index: 2,
          record: {
            type: 'response_item',
            timestamp: '2026-12-24T12:00:00Z',
            payload: {
              type: 'message',
              role: 'user',
              content: [{ type: 'input_text', text: wireText }],
            },
          },
        },
        {
          index: 3,
          record: {
            type: 'event_msg',
            timestamp: '2026-12-24T12:00:01Z',
            payload: { type: 'task_complete', turn_id: 'turn-1' },
          },
        },
      ],
      session,
    )
    const userMessages = events.flatMap((event) =>
      event.type === 'item.completed' && event.item.type === 'message' && event.item.role === 'user'
        ? [event.item]
        : [],
    )
    expect(userMessages).toHaveLength(1)
    expect(userMessages[0]).toMatchObject({
      text: 'read the attached file',
      attachments: ['/Users/alice/Pictures/shot.png', ...files],
    })
  })

  it('does not strip user-written text that is not a valid absolute-path attachment list', () => {
    const userText = 'Summary\n\nAttached file paths:\n- relative/file.md'
    expect(splitAttachedFilePaths(userText)).toEqual({ text: userText, files: [] })
  })
})
