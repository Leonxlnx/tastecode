import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '../core/dev'
import { toolRow } from './items'
import { ChatMirror } from './mirror'
import { doingOf, rowTitle } from './words'

const CWD = 'C:\\work\\hello'
const step = (over: Partial<Item>, cwd = CWD) =>
  toolRow(
    's',
    { id: 's', turnId: 't', type: 'tool_call', status: 'completed', createdAt: 0, ...over },
    cwd,
  )
/** What a row says: its name and what it is on. */
const says = (over: Partial<Item>, cwd = CWD) => {
  const row = step(over, cwd)
  return [rowTitle(row), row.detail].filter(Boolean).join(' ')
}
const call = (name: string, args?: unknown, output?: string) => ({
  text: [name, args && JSON.stringify(args), output].filter(Boolean).join('\n'),
})

describe("a command's row", () => {
  it('says what is run, and keeps the whole of it to open and to copy', () => {
    const command =
      '"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe" -Command \'Set-Location C:\\work\\hello; npm test\''
    const row = step({ type: 'command', command })
    expect(row).toMatchObject({ title: 'Run', detail: 'npm test', full: command })
    expect(doingOf(step({ type: 'command', command, status: 'started' }))).toBe('Running npm test')
    expect(says(call('Bash', { command: 'cd "C:/work/hello" && cat README.md' }))).toBe(
      'Run cat README.md',
    )
    // One that is all of it needs nothing more.
    expect(step({ type: 'command', command: 'npm test' }).full).toBeUndefined()
  })

  it('has what the agent said the command is for', () => {
    const command = 'pnpm vitest run src/login.test.ts --reporter=dot'
    const row = step({ type: 'command', command, purpose: 'Run the login tests.\nTwice.' })
    expect(row).toMatchObject({ detail: command })
    expect(row.about).toMatch(/^Run the login tests/)
    expect(step(call('Bash', { command, description: 'Run the login tests' })).about).toBe(
      'Run the login tests',
    )
    // Only a command's: another tool's row says what it is on already.
    expect(step(call('Read', { file_path: 'a.ts', description: 'x' })).about).toBeUndefined()
    expect(step({ type: 'command', command }).about).toBeUndefined()
  })

  it('never shows the name of a tool as a command', () => {
    expect(says({ type: 'command', command: 'command' })).toBe('Run a command')
    expect(says({ type: 'command', command: 'run_terminal_command' })).toBe('Run a command')
  })
})

describe('the tools agents name in their own ways', () => {
  // The first ones as the adapters' fixtures have them (Grok 1.0.106, Codex 0.163 and 0.166).
  const table: [says: string, item: Partial<Item>][] = [
    ['Read notes.txt', call('read_file', { target_file: 'C:\\work\\hello\\notes.txt', limit: 5 })],
    ['List files', call('list_dir', { target_directory: '.' })],
    ['List files src', call('list_dir', { target_directory: 'C:\\work\\hello\\src' })],
    [
      'Check on work in the background',
      call('get_command_or_subagent_output', {
        task_ids: ['01a14ad8-8b75-7fe0-a37c-339fe7cab3dc'],
        timeout_ms: 60000,
      }),
    ],
    ['Look at a picture shot.png', { text: 'image view\nshot.png' }],
    ['Search the web tide tables', call('web search', { query: 'tide tables' })],
    ['Fetch vite.dev/guide', call('web search', { url: 'https://vite.dev/guide' })],
    [
      'Search hmr on vite.dev/guide',
      call('web search', { url: 'https://vite.dev/guide', pattern: 'hmr' }),
    ],
    ['Read a hook’s message', { text: 'hook prompt' }],
    // As a saved session of Codex has them.
    [
      'Wait for a running command',
      call('write_stdin', { session_id: 41, chars: '' }, 'still at it'),
    ],
    ['Type into a running command yes', call('write_stdin', { session_id: 41, chars: 'yes\n' })],
    ['Stop a running command', call('write_stdin', { session_id: 41, chars: '\u0003' })],
    ['Wait for a running command', call('wait', { cell_id: '3', yield_time_ms: 10000 })],
    [
      'Search the web node lts',
      { text: 'Web search\n{\n  "type": "search",\n  "query": "node lts"\n}' },
    ],
    [
      'Fetch nodejs.org/en',
      { text: 'Web search\n{\n  "type": "open_page",\n  "url": "https://nodejs.org/en/"\n}' },
    ],
    [
      'Search LTS on nodejs.org',
      call('Web search', { type: 'find_in_page', url: 'https://nodejs.org', pattern: 'LTS' }),
    ],
    ['Make a picture', { text: 'Image generated' }],
    ['Look at a picture shot.png', call('view_image', { path: 'C:\\tmp\\shot.png' })],
    // Claude Code's.
    ['Wait for a running command', call('BashOutput', { bash_id: 'bash_1' })],
    ['Stop a running command', call('KillShell', { shell_id: 'bash_1' })],
    ['Check on work in the background', call('TaskOutput', { task_id: 'b7f3', block: true })],
    ['Update the task list Fix the login', call('TaskCreate', { subject: 'Fix the login' })],
    ['Update the task list', call('TaskUpdate', { taskId: '3', status: 'completed' })],
    ['Write to a subagent Go on', call('SendMessage', { to: 'a1', message: 'Go on' })],
    // MCP servers' tools, as the agents name them.
    ['List issues github', call('mcp__github__list_issues', { state: 'open' })],
    ['List issues github', call('github.list_issues', { state: 'open' })],
    ['Search files Google Drive', call('mcp__claude_ai_Google_Drive__search_files', { q: 'x' })],
    ['Get page', call('mcp__5d1f0c3a-8d0e-4b5e-9d0f-3a5b6c7d8e9f__get_page', { id: '1' })],
    // Words an ACP agent chose for its step.
    ['Read src/App.tsx', { text: 'Reading src/App.tsx' }],
    ['Checking src\\App.tsx', { text: 'checking `C:\\work\\hello\\src\\App.tsx`' }],
    ['Search the web rust 2024 edition', { text: 'Web search: "rust 2024 edition"' }],
    ['Fetch example.com', { text: 'Fetch: https://example.com' }],
    // As Grok's adapter names its steps, its input after them.
    [
      'Read notes.txt',
      call('Read C:\\repo\\notes.txt', { target_file: 'C:\\repo\\notes.txt', limit: 5 }),
    ],
    ['List files repo', call('Listed C:\\repo', { target_directory: 'C:\\repo' })],
    ['Search "needle" in the chat’s folder', call('Searched needle', { pattern: 'needle' })],
    [
      'Edit src/a.ts',
      call('search_replace', {
        file_path: 'C:\\work\\hello\\src\\a.ts',
        old_string: 'a',
        new_string: 'b',
      }),
    ],
    ['Write a.ts', call('write_file', { path: 'C:\\work\\hello\\a.ts', content: 'x' })],
    // As opencode's names its card.
    ['Ask a question', call('question', { questions: [{ question: 'Which color?' }] })],
    // As agents that speak ACP title theirs.
    ['Write wake.txt', { text: 'Write wake.txt' }],
    ['Edit src/a.ts', { text: 'Edit src/a.ts' }],
    ['Read notes.txt', { text: 'notes.txt' }],
    ['Fetch a.b/c', { text: 'https://a.b/c' }],
    ['Send mail toy', { text: 'toy__send_mail' }],
    ['Node.js | endoflife.date', { text: 'Node.js | endoflife.date' }],
    ['Use a tool', { text: 'tool' }],
    ['Use a tool', {}],
    [
      'Edit src/a.ts',
      { text: 'apply_patch\n\n*** Begin Patch\n*** Update File: src/a.ts\n@@\n-a\n+b' },
    ],
    // Unknown ones: their name, and no id or data after it.
    ['Fetch URL list', call('fetch_url_list', { request_id: 'req_011CNha8iCJc', ids: '[1,2]' })],
    ['Do things two words', call('doThings', { id: 'x1', note: 'two words' })],
    ['Do things src/a.ts', call('doThings', { path: 'C:/work/hello/src/a.ts' })],
    [
      'Do things',
      call('doThings', { password: 'hunter2', accessToken: 'abc', apiKey: 'sk-ab-cd' }),
    ],
    ['Edit a.ipynb', call('NotebookEdit', { notebook_path: 'C:\\work\\hello\\a.ipynb' })],
    // No name at all: its id or its data stands where that would be.
    ['Use a tool', { text: '01a14ad8-8b75-7fe0-a37c-339fe7cab3dc' }],
    ['Use a tool', { text: '{"a":1}' }],
    // Names of tools, that only look like a step with what it is on.
    ['List issues', { text: 'List issues' }],
    ['Search issues', { text: 'Search issues' }],
    ['View logs', { text: 'View logs' }],
    ['Search for "foo" in src', { text: 'Search for "foo" in src' }],
    ['List files src', { text: 'List files in src' }],
  ]
  for (const [said, item] of table) it(said, () => expect(says(item)).toBe(said))

  it('has words for the line of a running turn as well', () => {
    const doing = (item: Partial<Item>) => doingOf(step({ ...item, status: 'started' }))
    expect(doing(call('write_stdin', { chars: '' }))).toBe('Waiting for a running command')
    expect(doing(call('list_dir', { path: 'src' }))).toBe('Listing files in src')
    expect(doing(call('view_image', { path: '/a/b.png' }))).toBe('Looking at b.png')
    expect(doing(call('TaskCreate', { subject: 'x' }))).toBe('Updating the task list')
  })
})

describe('why a tool failed', () => {
  const why = (output: string) => step({ status: 'failed', text: `lookup\n{}\n${output}` }).why

  it('is said in the words its data has, never as data', () => {
    expect(why('{"error":{"code":-32602,"message":"No page \\"home\\" here"}}')).toBe(
      'No page "home" here',
    )
    expect(
      why('{\n  "isError": true,\n  "content": [{ "type": "text", "text": "Not found" }]\n}'),
    ).toBe('Not found')
    expect(why('[{"error":"Sign in first\\nthen again"}]')).toBe('Sign in first')
    expect(why('The page [home] is gone')).toBe('The page [home] is gone')
    // Data without a word for it says nothing, nor does no answer at all.
    expect(why('{"error":{"code":1,"message":""}}')).toBeUndefined()
    expect(why('undefined')).toBeUndefined()
    expect(why('[object Object]')).toBeUndefined()
  })

  it('is not what the agent writes over every answer', () => {
    expect(why('Script failed\nWall time 0.1 seconds\nOutput:\n\nThe file is gone')).toBe(
      'The file is gone',
    )
    expect(why('Exit code 2\nNo such branch')).toBe('No such branch')
  })

  it('is found in what a command printed, also where it came as a call', () => {
    const output = 'Exit code 1\nrunning 2 tests\n✓ one\nError: Expected 1 to be 2\ndone'
    const row = step({ status: 'failed', ...call('exec_command', { cmd: 'npm test' }, output) })
    expect(row.why).toBe('Error: Expected 1 to be 2')
  })
})

describe('a script that runs the tools', () => {
  const script = (text: string, output = 'Script completed\nOutput:\nok') => ({
    text: `exec\n\n${text}\n\n${output}`,
  })

  it('says the command it runs, however that is quoted', () => {
    const row = step(
      script(
        'const r = await tools.exec_command({cmd: "git status --short", yield_time_ms: 1000});\ntext(r.output);',
      ),
    )
    expect(row).toMatchObject({ tool: 'run', title: 'Run', detail: 'git status --short' })
    expect(says(script("await tools.exec_command({ 'cmd': 'rg \\'a b\\' src' })"))).toBe(
      "Run rg 'a b' src",
    )
    expect(says(script('await tools.exec_command({cmd: `npm run ${name}\nls`})'))).toBe(
      'Run npm run ${name} …',
    )
    expect(
      says(
        script(
          'await Promise.all([tools.exec_command({cmd:"ls"}), tools.exec_command({cmd:"pwd"})])',
        ),
      ),
    ).toBe('Run ls and 1 more')
  })

  it('says what else it does, in words', () => {
    expect(says(script('await tools.write_stdin({session_id: 3, chars: ""})'))).toBe(
      'Wait for a running command',
    )
    expect(
      says(
        script('await tools.apply_patch("*** Begin Patch\\n*** Update File: src/a.ts\\n@@\\n")'),
      ),
    ).toBe('Edit src/a.ts')
    expect(says(script('await tools.mcp__github__list_issues({})'))).toBe('List issues github')
    expect(says(script('text(1 + 1)'))).toBe('Run a script')
    // A command kept elsewhere: still no "Run a command" with nothing after it.
    expect(says(script('for (const cmd of all) await tools.exec_command({cmd})'))).toBe(
      'Run a script',
    )
  })

  const events = (items: Partial<Item>[]): DomainEvent[] => [
    { type: 'turn.started', turn: { id: 't', threadId: 'th', status: 'running', createdAt: 0 } },
    ...items.map((item, at): DomainEvent => ({
      type: 'item.completed',
      item: {
        id: `i${at}`,
        turnId: 't',
        type: 'tool_call',
        status: 'completed',
        createdAt: at,
        ...item,
      },
    })),
  ]
  const rows = (items: Partial<Item>[]) => {
    const mirror = new ChatMirror({
      cwd: CWD,
      setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
    })
    mirror.replay(events(items).map((event, at) => ({ seq: at + 1, event })))
    return mirror
      .history()
      .items.flatMap((row) =>
        row.kind === 'tool' ? [`${rowTitle(row)} ${row.detail ?? ''}`.trim()] : [],
      )
  }
  const RUNS = script('const r = await tools.exec_command({cmd: "git status"});')

  it('leaves the row to the command it started, once that is told of', () => {
    expect(rows([RUNS])).toEqual(['Run git status'])
    expect(rows([RUNS, { type: 'command', command: 'git status' }])).toEqual(['Run git status'])
    // The way to it is looked at in between: it stands where it began.
    expect(
      rows([RUNS, call('wait', { cell_id: '1' }), { type: 'command', command: 'git status' }]),
    ).toEqual(['Run git status', 'Wait for a running command'])
    // However each of the two writes it, and as far as the script says it.
    const quoted = script('await tools.exec_command({cmd: "rg \\"a b\\" src"})')
    expect(rows([quoted, { type: 'command', command: `bash -lc 'rg "a b" src'` }])).toHaveLength(1)
    const there = script("await tools.exec_command({cmd: 'cd apps/ui && ls -la'})")
    expect(rows([there, { type: 'command', command: 'ls -la' }])).toEqual(['Run ls -la'])
    const named = script('await tools.exec_command({cmd: `npm run ${name}`})')
    expect(rows([named, { type: 'command', command: 'npm run lint' }])).toEqual([
      'Run npm run lint',
    ])
  })

  it('stays where what follows is not its own', () => {
    expect(
      rows([RUNS, call('Read', { file_path: 'a.ts' }), { type: 'command', command: 'ls' }]),
    ).toEqual(['Run git status', 'Read a.ts', 'Run ls'])
    expect(rows([script('text(1)'), { type: 'command', command: 'ls' }])).toEqual([
      'Run a script',
      'Run ls',
    ])
    // A command of someone else beside it, and then its own.
    expect(
      rows([
        RUNS,
        { type: 'command', command: 'ls' },
        { type: 'command', command: 'pwsh -Command "git status"' },
      ]),
    ).toEqual(['Run git status', 'Run ls'])
  })

  it('says so when it breaks after the command that has its row', () => {
    const base = { turnId: 't', createdAt: 0 }
    const text = script(
      'await tools.exec_command({cmd: "ls"}); await tools.apply_patch(patch)',
      'Script failed\nWall time 0.1 seconds\nOutput:\n\nError: src/a.ts has other lines',
    ).text
    const broken = { ...base, id: 's', type: 'tool_call', status: 'failed', text } as const
    const command = { ...base, id: 'c', type: 'command', command: 'ls' } as const
    const play = (status: 'completed' | 'failed') => {
      const mirror = new ChatMirror({
        cwd: CWD,
        setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
      })
      mirror.replay(
        [
          events([])[0]!,
          { type: 'item.started' as const, item: { ...broken, status: 'started' as const } },
          { type: 'item.completed' as const, item: { ...command, status } },
          { type: 'item.completed' as const, item: broken },
          { type: 'item.completed' as const, item: broken },
        ].map((event, at) => ({ seq: at + 1, event })),
      )
      return mirror.history().items.filter((row) => row.kind === 'tool')
    }
    expect(play('completed')).toMatchObject([
      { title: 'Run', detail: 'ls', state: 'done' },
      { title: 'Run a script', state: 'failed', why: 'Error: src/a.ts has other lines' },
    ])
    // A command that failed says it already.
    expect(play('failed')).toMatchObject([{ detail: 'ls', state: 'failed' }])
  })

  it('makes one row of looks at a running command one after the other that saw nothing', () => {
    const look = (output: string) => call('write_stdin', { session_id: 1, chars: '' }, output)
    const nothing =
      'Chunk ID: 1\nWall time: 10.0 seconds\nProcess running with session ID 1\nOutput:'
    expect(rows([look(nothing), look(nothing), look('done')])).toEqual([
      'Wait for a running command',
    ])
    expect(rows([look('half of it'), look('done')])).toHaveLength(2)
  })

  it('tells a long chat under way nothing again but the row that changes', () => {
    const mirror = new ChatMirror({
      cwd: CWD,
      setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
    })
    const said = () => {
      const { events, reset } = mirror.drain()
      const ids = events.flatMap((one) => ('item' in one ? [one.item.id] : []))
      return { reset, rows: [...new Set(ids)] }
    }
    const step = (item: Partial<Item>, type: 'item.started' | 'item.completed') =>
      mirror.apply({
        type,
        item: {
          id: 's',
          turnId: 't',
          type: 'tool_call',
          status: type === 'item.started' ? 'started' : 'completed',
          createdAt: 0,
          ...item,
        },
      })
    mirror.apply(events([])[0]!)
    step(RUNS, 'item.started')
    said()
    const command = { id: 'c', type: 'command', command: 'git status' } as const
    step(command, 'item.started')
    expect(said()).toEqual({ reset: false, rows: ['s'] })
    // What is still told of the script is not the command's.
    mirror.apply({ type: 'item.delta', itemId: 's', turnId: 't', textDelta: 'more' })
    step(RUNS, 'item.completed')
    expect(said()).toEqual({ reset: false, rows: [] })
    step({ ...command, text: 'clean' }, 'item.completed')
    expect(said()).toEqual({ reset: false, rows: ['s'] })
    const look = call('write_stdin', { session_id: 1, chars: '' })
    for (const id of ['p1', 'p2']) {
      step({ ...look, id }, 'item.started')
      step({ ...look, id }, 'item.completed')
      expect(said()).toEqual({ reset: false, rows: ['p1'] })
    }
    expect(mirror.history().items).toMatchObject([
      // Found by its own id too, as the Tasks tab knows it.
      { id: 's', step: 'c', detail: 'git status', output: 'clean', state: 'done' },
      { id: 'p1', step: 'p2', title: 'Wait for a running command', state: 'done' },
    ])
  })

  it('keeps the command of a step whose end does not name it again', () => {
    const mirror = new ChatMirror({
      cwd: CWD,
      setup: { agent: 'codex', model: '', effort: '', mode: 'ask' },
    })
    const base = { id: 'c', turnId: 't', type: 'command' as const, createdAt: 0 }
    mirror.apply({ type: 'item.started', item: { ...base, status: 'started', command: 'ls' } }, 1)
    mirror.apply({ type: 'item.completed', item: { ...base, status: 'completed' } }, 2)
    expect(mirror.history().items[0]).toMatchObject({ detail: 'ls', state: 'done' })
  })
})
