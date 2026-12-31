import { describe, expect, it } from 'vitest'
import type { DomainEvent, Item } from '../core/dev'
import { ChatMirror } from './mirror'
import { shortDetail } from '../../chat/step-text'
import { doingOf, rowTitle } from './words'

const SETUP = { agent: 'claude-code', model: '', effort: '', mode: 'ask' as const }

const started: DomainEvent = {
  type: 'turn.started',
  turn: { id: 't1', threadId: 'th', status: 'running', createdAt: 1000 },
}
const step = (over: Partial<Item> & Pick<Item, 'id' | 'type'>, running = true): DomainEvent => ({
  type: running ? 'item.started' : 'item.completed',
  item: { turnId: 't1', status: running ? 'started' : 'completed', createdAt: 1000, ...over },
})

const doingAfter = (events: DomainEvent[]) => {
  const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
  for (const [index, event] of events.entries()) chat.apply(event, index + 1)
  return chat.history().info.doing
}

describe('the line over the chat box while a step runs', () => {
  it('names the step under way and what it is on', () => {
    const edit = { id: 'e1', type: 'file_change' as const, path: 'E:/work/app/src/index.html' }
    expect(doingAfter([started, step(edit)])).toBe('Editing index.html')
    const run = { id: 'r1', type: 'command' as const, command: 'npm test' }
    expect(doingAfter([started, step(edit), step(run)])).toBe('Running npm test')
  })

  it('names the command, not the folder it goes to first', () => {
    const line = (command: string) =>
      doingAfter([started, step({ id: 'r', type: 'command', command })])
    const node = 'node -e "setTimeout(() => {}, 9)"'
    expect(line(`Set-Location 'C:\\work\\another site'; ${node}`)).toBe('Running node script')
    expect(line('cd "/srv/another site" && npm test')).toBe('Running npm test')
    expect(line('cd /srv/site\nnpm test')).toBe('Running npm test')
    expect(line('cd /srv/site\nnpm test\nnpm run lint')).toBe('Running npm test …')
    expect(line('npm test\nnpm run lint')).toBe('Running npm test …')
    // Only going there is all it does.
    expect(line('cd /srv/site')).toBe('Running cd /srv/site')
  })

  it('goes back to its word when that step ends, not when an earlier one does', () => {
    const read = { id: 'a', type: 'tool_call' as const, text: 'Read\n{"file_path":"a.ts"}' }
    const grep = { id: 'b', type: 'tool_call' as const, text: 'Grep\n{"pattern":"peek"}' }
    // The search's own words follow the verb (they may name where it searches too).
    expect(doingAfter([started, step(read), step(grep), step(read, false)])).toMatch(
      /^Searching for .*peek/,
    )
    expect(doingAfter([started, step(read), step(read, false)])).toBe('')
  })

  it('stays on a step that still runs when another beside it ends', () => {
    const run = { id: 'r', type: 'command' as const, command: 'npm test' }
    const read = { id: 'a', type: 'tool_call' as const, text: 'Read\n{"file_path":"a.ts"}' }
    const both = [started, step(run), step(read)]
    expect(doingAfter(both)).toBe('Reading a.ts')
    expect(doingAfter([...both, step(read, false)])).toBe('Running npm test')
    expect(doingAfter([...both, step(read, false), step(run, false)])).toBe('')
  })

  it('leaves a step the agent let run on once it writes or thinks again', () => {
    const server = { id: 's', type: 'command' as const, command: 'npm run dev' }
    const words = { id: 'm', type: 'message' as const, role: 'assistant' as const }
    const thought = { id: 'k', type: 'reasoning' as const }
    const read = { id: 'a', type: 'tool_call' as const, text: 'Read\n{"file_path":"a.ts"}' }
    expect(doingAfter([started, step(server), step(words)])).toBe('')
    expect(doingAfter([started, step(server), step(thought)])).toBe('')
    // Text whose start was never said, too.
    const piece: DomainEvent = { type: 'item.delta', turnId: 't1', itemId: 'm', textDelta: 'It' }
    expect(doingAfter([started, step(server), piece])).toBe('')
    expect(doingAfter([started, step(server), step(words), step(read), step(read, false)])).toBe('')
  })

  it("calls the steps the agent announced by the agent's own words", () => {
    const says = (text: string, id = 'm'): DomainEvent[] => [
      step({ id, type: 'message', role: 'assistant' }),
      step({ id, type: 'message', role: 'assistant', text }, false),
    ]
    const read = (id: string) => ({
      id,
      type: 'tool_call' as const,
      text: `Read\n{"file_path":"${id}.ts"}`,
    })
    const look = [started, ...says('Found it. Let me look at the routes.')]
    // Nothing runs yet: it thinks.
    expect(doingAfter(look)).toBe('')
    const both = [...look, step(read('a')), step(read('b'))]
    expect(doingAfter(both)).toBe('Look at the routes')
    expect(doingAfter([...both, step(read('b'), false)])).toBe('Look at the routes')
    const over = [...both, step(read('a'), false), step(read('b'), false)]
    expect(doingAfter(over)).toBe('')
    // The next step is its next move, and so is one after it thought.
    expect(doingAfter([...over, step(read('c'))])).toBe('Reading c.ts')
    const thought = step({ id: 'k', type: 'reasoning' })
    expect(doingAfter([...look, thought, step(read('c'))])).toBe('Reading c.ts')
    // Words that only say what is so name nothing.
    expect(doingAfter([started, ...says('The tests pass.'), step(read('c'))])).toBe('Reading c.ts')
    expect(doingAfter([...both, ...says('Both are fine.', 'n'), step(read('c'))])).toBe(
      'Reading c.ts',
    )
    // What it waits for by itself comes first.
    const wait = step({ id: 'w', type: 'notice', text: 'Compacting the conversation' })
    expect(doingAfter([...both, wait])).toBe('Compacting the conversation')
  })

  it('counts several helpers at work, and goes back to them after a step of its own', () => {
    const helper = (id: string, state: 'running' | 'completed' = 'running') =>
      step(
        {
          id,
          type: 'tool_call',
          text: 'Agent\n{"description":"Look around"}',
          subagent: { id, description: `Look at ${id}`, state, background: true },
        },
        false,
      )
    const words = { id: 'm', type: 'message' as const, role: 'assistant' as const }
    const run = { id: 'r', type: 'command' as const, command: 'npm test' }
    const three = [started, helper('h1'), helper('h2'), helper('h3')]
    expect(doingAfter([started, helper('h1')])).toBe('Subagent: Look at h1')
    expect(doingAfter(three)).toBe('Running 3 subagents')
    // The agent waits for them, whatever it says meanwhile.
    expect(doingAfter([...three, step(words), step(run)])).toBe('Running npm test')
    expect(doingAfter([...three, step(words), step(run), step(run, false)])).toBe(
      'Running 3 subagents',
    )
    expect(doingAfter([...three, helper('h2', 'completed')])).toBe('Running 2 subagents')
    expect(doingAfter([...three, helper('h2', 'completed'), helper('h3', 'completed')])).toBe(
      'Subagent: Look at h1',
    )
  })

  it('says what the agent waits for by itself, and keeps a line of it once it is over', () => {
    const rows = (events: DomainEvent[]) => {
      const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
      for (const [index, event] of events.entries()) chat.apply(event, index + 1)
      return chat.history().items.flatMap((item) => (item.kind === 'notice' ? [item.text] : []))
    }
    const wait = { id: 'w', type: 'notice' as const, text: 'Compacting the conversation' }
    const over = { ...wait, text: 'Compacted the conversation: 168k tokens are now 21k' }
    const run = { id: 'r', type: 'command' as const, command: 'npm run dev' }
    const waiting = [started, step(run), step(wait)]
    expect(doingAfter(waiting)).toBe('Compacting the conversation')
    expect(rows(waiting)).toEqual([])
    // Before a step that runs on beside it, and whatever its tries say.
    expect(doingAfter([...waiting, step({ ...run, id: 'r2' })])).toBe('Compacting the conversation')
    expect(doingAfter([...waiting, step({ ...wait, text: 'Trying again, 2 of 5' })])).toBe(
      'Trying again, 2 of 5',
    )
    expect(doingAfter([...waiting, step(over, false)])).toBe('Running npm run dev')
    expect(rows([...waiting, step(over, false)])).toEqual([over.text])
    // The turn ended in it: its own line says how.
    const failed: DomainEvent = {
      type: 'item.completed',
      item: { ...wait, turnId: 't1', status: 'failed', createdAt: 1000 },
    }
    expect(doingAfter([started, step(wait), failed])).toBe('')
    expect(rows([started, step(wait), failed])).toEqual([])
  })

  it('knows since when all that runs is past its own time limit', () => {
    const overdueAfter = (events: DomainEvent[]) => {
      const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
      for (const [index, event] of events.entries()) chat.apply(event, index + 1)
      return chat.history().info.overdue ?? 0
    }
    const run = { id: 'r', type: 'command' as const, command: 'npm test', timeoutMs: 120_000 }
    // Its limit, and half a minute for its agent to stop it.
    expect(overdueAfter([started, step(run)])).toBe(151_000)
    // A command whose agent names no limit has none: a build may take an hour.
    const free = { ...run, id: 'f', timeoutMs: undefined }
    expect(overdueAfter([started, step(free)])).toBe(0)
    // Beside something without a limit nobody knows what the agent waits for.
    expect(overdueAfter([started, step(run), step(free)])).toBe(0)
    const read = { id: 'a', type: 'tool_call' as const, text: 'Read\n{"file_path":"a.ts"}' }
    expect(overdueAfter([started, step(run), step(read)])).toBe(0)
    // The read was over at 5000: the command may have waited for it until then.
    expect(overdueAfter([started, step(run), step(read), step(read, false)])).toBe(155_000)
    expect(overdueAfter([started, step(run), step(run, false)])).toBe(0)
    // The agent went on without it.
    expect(overdueAfter([started, step(run), step({ id: 'k', type: 'reasoning' })])).toBe(0)
    const end: DomainEvent = { type: 'turn.completed', turnId: 't1', status: 'completed' }
    expect(overdueAfter([started, step(run), end])).toBe(0)
  })

  it('gives a command its whole time after what it may have waited for', () => {
    // Claude asks for both at once, and runs them one after the other.
    let now = 1000
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => now })
    const types = { id: 'a', type: 'command' as const, command: 'tsc', timeoutMs: 600_000 }
    const tests = { id: 'b', type: 'command' as const, command: 'npm test', timeoutMs: 300_000 }
    for (const event of [started, step(types), step(tests)]) chat.apply(event)
    expect(chat.history().info.overdue).toBe(631_000)
    now = 280_000
    chat.apply(step(types, false))
    expect(chat.history().info).toMatchObject({ doing: 'Running npm test', overdue: 610_000 })
    // Nothing that comes of it later takes that back.
    now = 281_000
    chat.apply(step(tests))
    expect(chat.history().info.overdue).toBe(610_000)
  })

  it('counts a command you allowed from your answer on, and names it at once', () => {
    let now = 5000
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => now })
    const ask: DomainEvent = {
      type: 'approval.requested',
      request: { id: 'q', kind: 'command', command: 'npm test', createdAt: 5000 },
    }
    for (const event of [started, ask]) chat.apply(event)
    now = 90_000
    chat.apply({ type: 'approval.resolved', id: 'q' })
    const { info, items } = chat.history()
    // The ask names no limit, so none is made up for it.
    expect(info.doing).toBe('Running npm test')
    expect(info.overdue ?? 0).toBe(0)
    expect(items).toMatchObject([{ state: 'running', at: 90_000 }])
  })

  it('counts it from your answer on when the chat is read again, too', () => {
    const command = (id: string) => ({
      id,
      type: 'command' as const,
      command: 'npm test',
      timeoutMs: 120_000,
    })
    const ask = (id: string): DomainEvent => ({
      type: 'approval.requested',
      request: { id, kind: 'command', command: 'npm test', createdAt: 1000 },
    })
    const answered = (id: string, resolvedAt?: number): DomainEvent => ({
      type: 'approval.resolved',
      id,
      ...(resolvedAt === undefined ? {} : { resolvedAt }),
    })
    const read = (events: DomainEvent[], seen = 0) => {
      const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 700_000 })
      const log = events.map((event, index) => ({ seq: index + 1, event }))
      // What this window saw live before it lost the server, then the rest from the log.
      for (const { seq, event } of log.slice(0, seen)) chat.apply(event, seq)
      chat.replay(log.slice(seen))
      return chat.history()
    }
    const events = [started, step(command('r')), ask('q'), answered('q', 661_000)]
    for (const seen of [0, 3]) {
      const { info, items } = read(events, seen)
      expect(items).toMatchObject([{ id: 'r', state: 'running', at: 661_000 }])
      expect(info).toMatchObject({ doing: 'Running npm test', overdue: 661_000 + 150_000 })
    }
    // The same command twice, side by side: each from its own answer.
    const twice = [...events, step(command('r2')), ask('q2'), answered('q2', 690_000)]
    expect(read(twice).items).toMatchObject([{ at: 661_000 }, { at: 690_000 }])
    // Written before the log said when: as it was.
    const old = [started, step(command('r')), ask('q'), answered('q')]
    expect(read(old).items).toMatchObject([{ state: 'running', at: 1000 }])
  })

  it('names nothing for more access you granted: it is there, and nothing runs by it', () => {
    const ask: DomainEvent = {
      type: 'approval.requested',
      request: {
        id: 'p',
        kind: 'permissions',
        reason: 'Network access to fetch packages',
        command: 'Requested access:\n{ "network": true }',
        createdAt: 5000,
      },
    }
    const run = { id: 'r', type: 'command' as const, command: 'npm ci' }
    const after = (answer: (chat: ChatMirror) => void) => {
      const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
      for (const event of [started, ask]) chat.apply(event)
      answer(chat)
      expect(chat.history().info.doing ?? '').toBe('')
      const [row] = chat.history().items
      expect(row).toMatchObject({ title: 'Grant extra access', state: 'done' })
      expect(row).not.toHaveProperty('at')
      chat.apply(step(run))
      expect(chat.history().info.doing).toBe('Running npm ci')
      chat.apply(step(run, false))
      expect(chat.history().info.doing).toBe('')
    }
    after((chat) => chat.settleApproval('ask:p', true))
    after((chat) => chat.apply({ type: 'approval.resolved', id: 'p' }))
  })

  it('names no step whose Allow did not go', () => {
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
    const request = { id: 'q', kind: 'command' as const, command: 'npm test', createdAt: 5000 }
    for (const event of [started, { type: 'approval.requested' as const, request }])
      chat.apply(event)
    chat.settleApproval('ask:q', true)
    expect(chat.history().info.doing).toBe('Running npm test')
    chat.settleApproval('ask:q', null)
    expect(chat.history()).toMatchObject({
      items: [{ state: 'asking' }],
      info: { doing: '' },
    })
  })

  it('starts each turn with nothing left of the last', () => {
    const end: DomainEvent = { type: 'turn.completed', turnId: 't1', status: 'completed' }
    const next: DomainEvent = {
      type: 'turn.started',
      turn: { id: 't2', threadId: 'th', status: 'running', createdAt: 9000 },
    }
    const run = { id: 'r', type: 'command' as const, command: 'npm run dev' }
    expect(doingAfter([started, step(run), end, next])).toBe('')
  })

  it('says what a think is about, by its newest heading, until it ends', () => {
    let clock = 5000
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => clock })
    const think = { id: 'r1', type: 'reasoning' as const }
    const doing = () => {
      clock += 1000
      chat.drain()
      return chat.info.doing
    }
    let seq = 0
    chat.apply(started, ++seq)
    chat.apply(step(think), ++seq)
    chat.delta('r1', 't1', 'The person wants a **small** change.\n', ++seq)
    expect(doing()).toBe('')
    chat.delta('r1', 't1', '**Reading the sto', ++seq)
    // Half a heading is none yet.
    expect(doing()).toBe('')
    chat.delta('r1', 't1', 're**\n\nIt keeps its rows.\n\n', ++seq)
    expect(doing()).toBe('Reading the store')
    chat.delta('r1', 't1', '**Planning the fix**\n', ++seq)
    expect(doing()).toBe('Planning the fix')
    // A step that runs meanwhile names itself; the think does not take the line back from it.
    chat.apply(step({ id: 'c1', type: 'command', command: 'npm test' }), ++seq)
    chat.delta('r1', 't1', '\n**Checking the tests**\n', ++seq)
    expect(doing()).toBe('Running npm test')
    chat.apply(step({ id: 'c1', type: 'command', command: 'npm test' }, false), ++seq)
    chat.delta('r1', 't1', 'They pass.\n', ++seq)
    expect(doing()).toBe('Checking the tests')
    chat.apply(step(think, false), ++seq)
    expect(doing()).toBe('')
  })

  it('names a think by its heading only while nothing that runs has a name', () => {
    let clock = 5000
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => clock })
    const think = { id: 'r1', type: 'reasoning' as const }
    const run = { id: 'c1', type: 'command' as const, command: 'npm test', timeoutMs: 120_000 }
    const doing = () => {
      clock += 1000
      return chat.history().info
    }
    for (const event of [started, step(think), step(run)]) chat.apply(event)
    // Its first heading comes while the command runs already.
    chat.delta('r1', 't1', '**Reading the store**\n')
    expect(doing()).toMatchObject({ doing: 'Running npm test', overdue: 151_000 })
    chat.apply(step(run, false))
    expect(doing()).toMatchObject({ doing: 'Reading the store', overdue: 0 })
    // The agent writes: what it thought about is behind it.
    chat.apply(step({ id: 'm', type: 'message', role: 'assistant' }))
    expect(doing().doing).toBe('')
  })

  it('leaves no heading behind of a think that ended while the window was away', () => {
    const think = { id: 'r1', type: 'reasoning' as const }
    const chat = new ChatMirror({ cwd: 'E:/work/app', setup: SETUP, now: () => 5000 })
    chat.apply(started, 1)
    chat.apply(step(think), 2)
    chat.delta('r1', 't1', '**Reading the store**\n', 3)
    expect(chat.history().info.doing).toBe('Reading the store')
    chat.replay([{ seq: 4, event: step(think, false) }])
    expect(chat.history().info.doing).toBe('')
  })

  it('reads its words from the row', () => {
    expect(doingOf({ tool: 'other', title: 'Ask user question' })).toBe('Ask user question')
    expect(doingOf({ tool: 'read', title: 'Read', detail: 'C:\\a\\b\\notes.md' })).toBe(
      'Reading notes.md',
    )
  })

  it('names every kind of step in plain words, also before its target arrives', () => {
    const line = (name: string, args: string) =>
      doingAfter([started, step({ id: 'x', type: 'tool_call', text: `${name}\n${args}` })])
    expect(line('Read', '{"file_path":"E:/work/app/src/a.ts"}')).toBe('Reading a.ts')
    expect(line('Grep', '{"pattern":"useState"}')).toMatch(/^Searching for "useState"/)
    expect(line('WebFetch', '{"url":"https://example.com/docs"}')).toBe('Fetching example.com/docs')
    expect(line('WebSearch', '{"query":"vite 7"}')).toBe('Searching the web for vite 7')
    expect(line('Agent', '{"description":"Explore the repo"}')).toBe('Subagent: Explore the repo')
    expect(line('Skill', '{"skill":"design-taste"}')).toBe('Using the skill design-taste')
    expect(line('mcp__github__list_issues', '{"repo":"a/b"}')).toBe('List issues · github')
    expect(
      line(
        'mcp__tastecode__start_thread',
        '{"title":"Check spacing","provider":"codex","model":"mini"}',
      ),
    ).toBe('Starting a new chat · Check spacing · codex · mini')
    expect(line('mcp__tastecode__browser_open', '{"url":"https://example.com"}')).toBe(
      'Opening example.com in the Browser',
    )
    expect(line('AskUserQuestion', '{"questions":[]}')).toBe('Asking you a question')
    expect(line('ExitPlanMode', '{"plan":"Do it"}')).toBe('Writing the plan')
    expect(line('TodoWrite', '{"todos":[]}')).toBe('Updating the task list')
    // A streamed call starts before its command or file arrives: never a bare verb.
    // A search streams in with no input yet (seen live: "Searching for in the chat’s folder").
    expect(line('Grep', '{}')).toBe('Searching')
    expect(line('Glob', '{}')).toBe('Searching')
    expect(doingAfter([started, step({ id: 'c', type: 'command', command: '' })])).toBe(
      'Running a command',
    )
    expect(doingAfter([started, step({ id: 'w', type: 'file_change', path: '' })])).toBe(
      'Editing a file',
    )
    const newFile = {
      id: 'n',
      type: 'file_change' as const,
      path: '',
      text: ['--- /dev/null', '+++ /dev/null', '@@ -0,0 +0,0 @@'].join('\n'),
    }
    expect(doingAfter([started, step(newFile)])).toBe('Writing a file')
  })

  it('is as short as the step row: the verb and a short object, never a pipeline or a path', () => {
    const pipeline =
      'Compress-Archive -Force -Path dist/site -DestinationPath site.zip | Select-Object FullName'
    const run = doingAfter([started, step({ id: 'r', type: 'command', command: pipeline })]) ?? ''
    expect(run).toBe(`Running ${shortDetail('run', pipeline)}`)
    expect(run).toBe('Running Compress-Archive -Force -Path dist/site…')
    expect(run).not.toContain('|')
    const deep = 'E:/work/app/apps/ui/src/features/composer/very/deep/folder/Composer.tsx'
    expect(doingAfter([started, step({ id: 'e', type: 'file_change', path: deep })])).toBe(
      'Editing Composer.tsx',
    )
    const line = (name: string, args: string) =>
      doingAfter([started, step({ id: 'x', type: 'tool_call', text: `${name}\n${args}` })])
    expect(line('Read', `{"file_path":"${deep}"}`)).toBe('Reading Composer.tsx')
    const query = 'how do I keep a long running vite dev server from restarting on dist changes'
    const web = line('WebSearch', JSON.stringify({ query })) ?? ''
    expect(web).toBe(`Searching the web for ${shortDetail('web', query)}`)
    expect(web.endsWith('…')).toBe(true)
    const brief =
      'Explore the repository and find every place where the working line is drawn and measured'
    expect(line('Agent', JSON.stringify({ description: brief }))).toBe(
      `Subagent: ${shortDetail('agent', brief)}`,
    )
    // Every object is cut at a word, never inside one.
    for (const said of [run, web]) {
      const object = said.replace(/…$/, '').split(' ').at(-1)!
      expect(pipeline + query).toContain(`${object} `)
    }
  })

  it('says what a command is for where the agent said so, and what it looks at where it only looks', () => {
    const said = (command: string, purpose?: string) =>
      doingAfter([
        started,
        step({ id: 'r', type: 'command', command, ...(purpose ? { purpose } : {}) }),
      ])
    expect(said('pnpm test 2>&1 | tail -30', 'Run the tests of the login form.')).toBe(
      'Run the tests of the login form',
    )
    expect(said("Get-ChildItem -Recurse -Filter '*.ts' src | Select-Object FullName")).toBe(
      'Listing files *.ts in src',
    )
    expect(said("sed -n '1,80p' src/login/form.ts")).toBe('Reading form.ts')
    expect(said("rg -n 'signIn' src | head -40")).toBe('Searching for signIn in src')
  })

  it('cuts a title that carries its object as the row does', () => {
    expect(doingOf({ tool: 'web', title: 'Web search: tide tables in Kiel' })).toBe(
      'Web search · tide tables in Kiel',
    )
    expect(doingOf({ tool: 'web', title: 'Web search:' })).toBe('Web search')
  })

  it('gives a row with nothing it is on yet a name in plain words', () => {
    expect(rowTitle({ title: 'Run' })).toBe('Run a command')
    expect(rowTitle({ title: 'Run', detail: 'npm test' })).toBe('Run')
    expect(rowTitle({ title: 'Write' })).toBe('Write a file')
    expect(rowTitle({ title: 'Ask a question' })).toBe('Ask a question')
  })
})
