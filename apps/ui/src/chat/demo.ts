/**
 * A stand-in for the host's chat service, for a plain browser (where there's no host): the
 * same messages in, the same out, with a scripted agent that reads, plans, asks before an
 * edit (in Ask first), edits, runs a check, writes an answer and wraps the turn up. So the
 * chat can be seen and tried. Nothing here runs in the desktop app, and nothing is kept.
 */
import type {
  ChatCommand,
  ChatEvent,
  ChatFile,
  ChatHunk,
  ChatInfo,
  ChatItem,
  ChatSetup,
  ChatSummary,
  ChatTask,
  ClientMessage,
  HostMessage,
} from '@yolren/contracts'

type Demo = {
  summary: ChatSummary
  info: ChatInfo
  items: ChatItem[]
  /** The script under way: stopped by clearing its timers. */
  timers: number[]
  /** What an open ask is waiting for, and what a question was answered. */
  go?: (allow: boolean) => void
  answers?: Record<string, string>
  since?: number
  serial: number
}

/** What Claude Code lists for a folder, a few of them. */
const COMMANDS: ChatCommand[] = [
  { name: 'review', description: 'Review the changes on this branch', own: true },
  { name: 'compact', description: 'Clear the conversation but keep a summary in context' },
  { name: 'context', description: 'Show how full the context is' },
  { name: 'init', description: 'Write a CLAUDE.md for this project' },
  { name: 'code-review', description: 'Review the current diff for bugs', hint: '[target]' },
  { name: 'security-review', description: 'Review the pending changes for security issues' },
  { name: 'simplify', description: 'Review the changed code for reuse and simplification' },
  { name: 'debug', description: 'Turn on debug logging and investigate', hint: '[issue]' },
  // Skills, as Claude Code lists them: long names, and what they do at length.
  {
    name: 'anthropic-skills:skill-creator',
    description:
      'Create new skills, modify and improve existing skills, and measure skill performance. Use when users want to create a skill from scratch, edit, or optimize an existing skill, run evals to test a skill, benchmark skill performance with variance analysis, or optimize a skill description for better triggering accuracy.',
  },
  {
    name: 'anthropic-skills:pdf',
    description:
      'Use this skill whenever the user wants to do anything with PDF files. This includes reading or extracting text and tables from PDFs, combining or merging multiple PDFs into one, splitting PDFs apart, rotating pages, adding watermarks, creating new PDFs, filling PDF forms, encrypting and decrypting PDFs, extracting images, and OCR on scanned PDFs to make them searchable.',
  },
  {
    name: 'frontend-design',
    description:
      'Create distinctive, production-grade frontend interfaces with high design quality. Use when the user asks to build web components, pages, or applications.',
    hint: '[what to build]',
    own: true,
  },
]

const ANSWER = `The sidebar now keeps its width while it peeks.

**What changed**

- \`sidebar.ts\` measures the column once, when the peek starts, instead of on every frame.
- The peek card reads that width from \`--peek-w\`, so nothing reflows as it slides.

\`\`\`ts
const width = column.getBoundingClientRect().width
card.style.setProperty('--peek-w', \`\${width}px\`)
\`\`\`

The typecheck passes. I didn't run the app, so the slide itself is unchecked.`

const HUNKS: ChatHunk[] = [
  {
    oldStart: 41,
    newStart: 41,
    lines: [
      ' export function peek(column: HTMLElement, card: HTMLElement) {',
      '-  const frame = () => {',
      '-    card.style.width = `${column.offsetWidth}px`',
      '-    requestAnimationFrame(frame)',
      '-  }',
      '-  frame()',
      '+  const width = column.getBoundingClientRect().width',
      "+  card.style.setProperty('--peek-w', `${width}px`)",
      ' }',
    ],
  },
]

const plan = (...states: ChatTask['state'][]): ChatTask[] =>
  ['Find where the peek is sized', 'Measure the width once', 'Run the typecheck'].map(
    (text, i) => ({ text, state: states[i] ?? 'pending' }),
  )

/** The stand-in's chats, kept in the browser so they outlast a reload (as the host's do). */
const KEPT = 'yolren.demo.chats'

function loadKept(): Map<string, Demo> {
  try {
    const saved = JSON.parse(localStorage.getItem(KEPT) ?? '[]') as Demo[]
    return new Map(
      saved.map(({ since: _since, ...chat }) => [
        chat.summary.id,
        {
          ...chat,
          // Nothing is under way after a reload.
          summary: { ...chat.summary, state: 'idle' },
          info: { ...chat.info, doing: '', since: 0 },
          items: chat.items.map((item) =>
            item.kind === 'tool' && (item.state === 'running' || item.state === 'asking')
              ? { ...item, state: 'failed' }
              : item.kind === 'text' || item.kind === 'thinking'
                ? { ...item, live: false }
                : item,
          ),
          timers: [],
        },
      ]),
    )
  } catch {
    return new Map()
  }
}

export function startDemo(tell: (message: HostMessage) => void) {
  const chats = loadKept()
  let saving = 0
  const keep = () => {
    clearTimeout(saving)
    saving = window.setTimeout(() => {
      try {
        const all = [...chats.values()].map(({ timers: _t, go: _g, ...chat }) => chat)
        localStorage.setItem(KEPT, JSON.stringify(all))
      } catch {
        // Too big to keep: it lasts until the page goes.
      }
    }, 400)
  }
  const list = () => {
    keep()
    tell({
      type: 'chat.list',
      chats: [...chats.values()].map((chat) => chat.summary).sort((a, b) => b.updated - a.updated),
    })
  }

  function emit(chat: Demo, ...events: ChatEvent[]) {
    for (const event of events) {
      if ('item' in event) {
        const at = chat.items.findIndex((item) => item.id === event.item.id)
        if (at < 0) chat.items.push(event.item)
        else chat.items[at] = event.item
      } else if ('add' in event) {
        const item = chat.items.find((one) => one.id === event.add)
        if (item?.kind === 'text') item.text += event.text
      } else Object.assign(chat.info, event.info)
    }
    keep()
    tell({ type: 'chat.events', chat: chat.summary.id, events })
  }

  function setState(chat: Demo, state: ChatSummary['state'], unread = chat.summary.unread) {
    chat.summary = { ...chat.summary, state, unread, updated: Date.now() }
    list()
  }

  /** The script: each step after its delay, one after another. */
  function play(chat: Demo, steps: [wait: number, run: () => void | Promise<void>][]) {
    let at = 0
    const next = () => {
      const step = steps[at++]
      if (!step) return
      chat.timers.push(
        window.setTimeout(async () => {
          await step[1]()
          next()
        }, step[0]),
      )
    }
    next()
  }

  function finish(chat: Demo, state: 'done' | 'stopped', files: ChatFile[] = []) {
    chat.timers.forEach(clearTimeout)
    chat.timers = []
    delete chat.go
    const ms = Date.now() - (chat.since ?? Date.now())
    const settled = chat.items.flatMap((item): ChatEvent[] =>
      item.kind === 'tool' && (item.state === 'running' || item.state === 'asking')
        ? [{ item: { ...item, state: 'failed' } }]
        : (item.kind === 'text' || item.kind === 'thinking') && item.live
          ? [{ item: { ...item, live: false } }]
          : [],
    )
    emit(
      chat,
      ...settled,
      {
        item: {
          id: `turn:${++chat.serial}`,
          kind: 'turn',
          state,
          ms,
          ...(state === 'done' ? { tokens: 1840, point: `p${chat.serial}` } : {}),
          files,
        },
      },
      ...(state === 'done'
        ? [
            {
              item: {
                id: `wrap:${chat.serial}`,
                kind: 'wrap' as const,
                recap:
                  'The peek card takes its width once, from the sidebar’s column, so it no longer reflows while it slides. The typecheck passes; the slide wasn’t checked in the app, and nothing is committed.',
                ask: 'Open a pull request for this?',
                replies: ['Yes, open it', 'Not now'],
              },
            },
          ]
        : []),
      {
        info: {
          doing: '',
          since: 0,
          turns: chat.info.turns + 1,
          worked: chat.info.worked + ms,
          tokens: {
            in: chat.info.tokens.in + 9200,
            out: chat.info.tokens.out + 1840,
            cached: chat.info.tokens.cached + 41_000,
          },
          cost: chat.info.cost + 0.21,
          context: { used: 58_400 + chat.info.turns * 9000, max: 1_000_000 },
          files: files.length ? files : chat.info.files,
        },
      },
    )
    delete chat.since
    setState(chat, 'idle', true)
  }

  function run(chat: Demo, prompt: string) {
    const n = ++chat.serial
    chat.since = Date.now()
    emit(chat, {
      info: { since: chat.since, doing: '', account: 'default', model: 'claude-opus-5-5' },
    })
    setState(chat, 'running')
    const tool = (
      id: string,
      rest: Omit<Extract<ChatItem, { kind: 'tool' }>, 'id' | 'kind'>,
    ): ChatEvent => ({ item: { id: `tool:${n}:${id}`, kind: 'tool', ...rest } })
    const file: ChatFile = { path: 'src/sidebar.ts', added: 2, removed: 5 }

    // A question, when the prompt asks for a choice.
    if (/\bwhich\b|\bask me\b/i.test(prompt)) {
      const question: Extract<ChatItem, { kind: 'question' }> = {
        id: `q:${n}`,
        kind: 'question',
        state: 'open',
        questions: [
          {
            question: 'Where should the width be measured?',
            multi: false,
            options: [
              {
                label: 'When the peek starts',
                detail: 'Once per peek. Right unless the sidebar resizes while it peeks.',
              },
              {
                label: 'On resize',
                detail: 'A ResizeObserver keeps it right if the window changes meanwhile.',
              },
              { label: 'Every frame', detail: 'What it does now.' },
            ],
          },
        ],
      }
      const end = () => {
        chat.timers = []
        const ms = Date.now() - (chat.since ?? Date.now())
        emit(
          chat,
          {
            item: {
              id: `turn:${++chat.serial}`,
              kind: 'turn',
              state: 'done',
              ms,
              tokens: 120,
              files: [],
              point: `p${chat.serial}`,
            },
          },
          { info: { doing: '', since: 0, turns: chat.info.turns + 1 } },
        )
        delete chat.since
        setState(chat, 'idle', true)
      }
      // Questions turned off: it makes the call itself, as the host tells the agent to.
      if (chat.info.setup.questions === false)
        return play(chat, [
          [
            700,
            () =>
              emit(chat, {
                item: {
                  id: `t:${n}`,
                  kind: 'text',
                  text: 'I went with measuring **when the peek starts**: once per peek, and right unless the sidebar resizes mid-peek.',
                },
              }),
          ],
          [200, end],
        ])
      return play(chat, [
        [
          600,
          () => {
            emit(chat, { item: question })
            setState(chat, 'waiting')
            chat.go = (allow) => {
              delete chat.go
              emit(chat, {
                item: {
                  ...question,
                  state: allow ? 'answered' : 'skipped',
                  ...(allow ? { answers: chat.answers ?? {} } : {}),
                },
              })
              setState(chat, 'running')
              play(chat, [
                [
                  500,
                  () =>
                    emit(chat, {
                      item: {
                        id: `t:${n}`,
                        kind: 'text',
                        text: allow
                          ? 'Noted. Say the word and I’ll make the change that way.'
                          : 'No problem. I’ll leave it as it is.',
                      },
                    }),
                ],
                [200, end],
              ])
            }
          },
        ],
      ])
    }

    // A pull request, when that's what was asked for.
    if (/pull request|\bpr\b|^yes, open it/i.test(prompt)) {
      return play(chat, [
        [
          500,
          () =>
            emit(
              chat,
              tool('push', {
                tool: 'run',
                name: 'Bash',
                title: 'Run',
                detail: 'git push -u origin fix/peek-width',
                state: 'running',
              }),
              { info: { doing: 'Pushing the branch' } },
            ),
        ],
        [
          1100,
          () =>
            emit(
              chat,
              tool('push', {
                tool: 'run',
                name: 'Bash',
                title: 'Run',
                detail: 'git push -u origin fix/peek-width',
                state: 'done',
                output: 'branch fix/peek-width set up to track origin/fix/peek-width',
              }),
            ),
        ],
        [
          300,
          () =>
            emit(
              chat,
              tool('pr', {
                tool: 'run',
                name: 'Bash',
                title: 'Run',
                detail: 'gh pr create --fill',
                state: 'running',
              }),
              { info: { doing: 'Opening the pull request' } },
            ),
        ],
        [
          1300,
          () =>
            emit(
              chat,
              tool('pr', {
                tool: 'run',
                name: 'Bash',
                title: 'Run',
                detail: 'gh pr create --fill',
                state: 'done',
                output: 'https://github.com/example/yolren/pull/128',
              }),
              { info: { pr: { url: 'https://github.com/example/yolren/pull/128', number: 128 } } },
            ),
        ],
        [
          300,
          () =>
            emit(chat, {
              item: {
                id: `t:${n}`,
                kind: 'text',
                text: 'Opened [example/yolren#128](https://github.com/example/yolren/pull/128) from `fix/peek-width`.',
              },
            }),
        ],
        [
          200,
          () => {
            chat.timers = []
            const ms = Date.now() - (chat.since ?? Date.now())
            emit(
              chat,
              {
                item: {
                  id: `turn:${++chat.serial}`,
                  kind: 'turn',
                  state: 'done',
                  ms,
                  tokens: 310,
                  files: [],
                  point: `p${chat.serial}`,
                },
              },
              {
                info: {
                  doing: '',
                  since: 0,
                  turns: chat.info.turns + 1,
                  worked: chat.info.worked + ms,
                },
              },
            )
            delete chat.since
            setState(chat, 'idle', true)
          },
        ],
      ])
    }

    // Commands side by side, as Claude Code runs several at once: all start together, and in
    // Ask first each waits for your say in turn while the rest wait under it.
    if (/\bat once\b|\bparallel\b|\bside by side\b/i.test(prompt)) {
      const commands = [
        ['whoami', 'yolren'],
        ['hostname', 'studio'],
        ['Get-ChildItem -Force | Select-Object Name, Length', 'apps  packages  README.md'],
        ['Get-Random -Minimum 1 -Maximum 1000', '412'],
        ['uname -a; echo "Bash $BASH_VERSION"', 'MINGW64_NT 3.6'],
        ['git --version; node --version', 'git 2.51, node 24'],
      ] as const
      const run = (i: number, state: 'running' | 'asking' | 'done' | 'denied') =>
        tool(`par${i}`, {
          tool: 'run',
          name: 'Bash',
          title: 'Run',
          detail: commands[i]![0],
          state,
          ...(state === 'done' ? { output: commands[i]![1] } : {}),
        })
      const each = commands.map((_, i): [number, () => void | Promise<void>] => [
        i === 0 ? 300 : 250,
        () => {
          if (chat.info.setup.mode !== 'ask') return void emit(chat, run(i, 'done'))
          emit(chat, run(i, 'asking'))
          setState(chat, 'waiting', true)
          return new Promise<void>((done) => {
            chat.go = (allow) => {
              delete chat.go
              emit(chat, run(i, allow ? 'running' : 'denied'))
              setState(chat, 'running')
              if (allow) setTimeout(() => emit(chat, run(i, 'done')), 300)
              done()
            }
          })
        },
      ])
      return play(chat, [
        [400, () => emit(chat, ...commands.map((_, i) => run(i, 'running')))],
        ...each,
        [
          500,
          () =>
            emit(chat, {
              item: { id: `t:${n}`, kind: 'text', text: 'All six ran side by side.' },
            }),
        ],
        [150, () => finish(chat, 'done')],
      ])
    }

    // A long run of commands, thinking a moment before each, when the prompt asks for checks.
    if (/\bcommands?\b|\btests?\b|\bchecks?\b/i.test(prompt)) {
      const commands = [
        ['git status --short', ' M src/sidebar.ts'],
        ['pnpm install --frozen-lockfile', 'Already up to date'],
        ['pnpm typecheck', 'Done in 3.1s'],
        ['pnpm lint', 'All matched files use Prettier code style!'],
        ['pnpm test --filter web', '42 passed'],
        ['git diff --stat', ' src/sidebar.ts | 7 ++---'],
        ['pnpm build', 'built in 4.2s'],
        ['ls apps/desktop/dist', 'host.cjs  main.cjs  preload.cjs  renderer'],
        ['node scripts/check.js', 'ok'],
      ] as const
      return play(chat, [
        ...commands.flatMap(([command, out], i): [number, () => void][] => [
          [250, () => emit(chat, { item: { id: `th:${n}:${i}`, kind: 'thinking', live: true } })],
          [
            500 + (i % 3) * 250,
            () => {
              emit(
                chat,
                { item: { id: `th:${n}:${i}`, kind: 'thinking', ms: 600 } },
                tool(`run${i}`, {
                  tool: 'run',
                  name: 'Bash',
                  title: 'Run',
                  detail: command,
                  state: 'running',
                }),
              )
            },
          ],
          [
            350 + (i % 2) * 400,
            () =>
              emit(
                chat,
                tool(`run${i}`, {
                  tool: 'run',
                  name: 'Bash',
                  title: 'Run',
                  detail: command,
                  state: 'done',
                  output: out,
                }),
              ),
          ],
        ]),
        [
          300,
          () =>
            emit(chat, {
              item: {
                id: `t:${n}`,
                kind: 'text',
                text: 'Everything passes: types, lint, tests and the build.',
              },
            }),
        ],
        [150, () => finish(chat, 'done')],
      ])
    }

    const edit = (state: 'running' | 'asking' | 'done') =>
      tool('edit', {
        tool: 'edit',
        name: 'Edit',
        title: 'Edit',
        detail: 'src/sidebar.ts',
        state,
        file,
        hunks: HUNKS,
        ...(state === 'asking' ? { always: 'Allow all edits in this chat' } : {}),
      })

    play(chat, [
      [350, () => emit(chat, { item: { id: `th:${n}`, kind: 'thinking', live: true } })],
      [
        900,
        () =>
          emit(
            chat,
            { item: { id: `th:${n}`, kind: 'thinking', ms: 900 } },
            { info: { tasks: plan('running') } },
          ),
      ],
      [
        250,
        () =>
          emit(
            chat,
            tool('grep', {
              tool: 'search',
              name: 'Grep',
              title: 'Search',
              detail: 'peek',
              state: 'running',
            }),
            { info: { doing: 'Searching for the peek' } },
          ),
      ],
      [
        600,
        () =>
          emit(
            chat,
            tool('grep', {
              tool: 'search',
              name: 'Grep',
              title: 'Search',
              detail: 'peek',
              state: 'done',
              output: 'src/sidebar.ts\nsrc/styles/sidebar.css',
            }),
            tool('read', {
              tool: 'read',
              name: 'Read',
              title: 'Read',
              detail: 'src/sidebar.ts',
              state: 'running',
            }),
            { info: { doing: 'Reading src/sidebar.ts' } },
          ),
      ],
      [
        550,
        () =>
          emit(
            chat,
            tool('read', {
              tool: 'read',
              name: 'Read',
              title: 'Read',
              detail: 'src/sidebar.ts',
              state: 'done',
              output: '118 lines',
            }),
            { info: { tasks: plan('done', 'running') } },
          ),
      ],
      [
        400,
        () => {
          emit(chat, edit('running'), { info: { doing: 'Editing src/sidebar.ts' } })
          if (chat.info.setup.mode !== 'ask') return
          // Ask first: the edit waits for your say.
          emit(chat, edit('asking'))
          setState(chat, 'waiting', true)
          return new Promise<void>((done) => {
            chat.go = (allow) => {
              delete chat.go
              if (!allow) {
                emit(
                  chat,
                  tool('edit', {
                    tool: 'edit',
                    name: 'Edit',
                    title: 'Edit',
                    detail: 'src/sidebar.ts',
                    state: 'denied',
                    file,
                    hunks: HUNKS,
                  }),
                )
                emit(chat, {
                  item: {
                    id: `t:${n}`,
                    kind: 'text',
                    text: 'Left as it was: the edit to `src/sidebar.ts` wasn’t allowed.',
                  },
                })
                return finish(chat, 'done')
              }
              // Allowed: it gets on with it at once, as the host says.
              emit(chat, edit('running'))
              setState(chat, 'running')
              done()
            }
          })
        },
      ],
      [500, () => emit(chat, edit('done'), { info: { tasks: plan('done', 'done', 'running') } })],
      [
        300,
        () =>
          emit(
            chat,
            tool('check', {
              tool: 'run',
              name: 'Bash',
              title: 'Run',
              detail: 'pnpm typecheck',
              state: 'running',
            }),
            { info: { doing: 'Running the typecheck' } },
          ),
      ],
      [
        1400,
        () =>
          emit(
            chat,
            tool('check', {
              tool: 'run',
              name: 'Bash',
              title: 'Run',
              detail: 'pnpm typecheck',
              state: 'done',
              output: '> yolren@0.1.0 typecheck\n> tsc --noEmit -p apps/web\n\nDone in 3.1s',
            }),
            { info: { tasks: plan('done', 'done', 'done'), doing: '' } },
          ),
      ],
      [
        300,
        () => {
          emit(chat, { item: { id: `t:${n}`, kind: 'text', text: '', live: true } })
          // The answer, a few letters at a time.
          return new Promise<void>((done) => {
            let at = 0
            const more = () => {
              const piece = ANSWER.slice(at, at + 9)
              at += 9
              if (piece) emit(chat, { add: `t:${n}`, text: piece })
              if (at < ANSWER.length) chat.timers.push(window.setTimeout(more, 24))
              else done()
            }
            more()
          })
        },
      ],
      [
        150,
        () => {
          emit(chat, { item: { id: `t:${n}`, kind: 'text', text: ANSWER } })
          finish(chat, 'done', [file])
        },
      ],
    ])
  }

  const history = (chat: Demo) =>
    tell({
      type: 'chat.history',
      chat: chat.summary.id,
      items: [...chat.items],
      info: { ...chat.info },
    })

  /** A new chat that starts as a copy of another, up to one of its items. */
  function fork(message: Extract<ClientMessage, { type: 'chat.fork' }>) {
    const source = chats.get(message.chat)
    if (!source || chats.has(message.to)) return
    const at = source.items.findIndex((item) => item.id === (message.before ?? message.after))
    if (at < 0) return
    const items = source.items.slice(0, message.before ? at : at + 1)
    const now = Date.now()
    const name = source.summary.title
    chats.set(message.to, {
      summary: {
        ...source.summary,
        id: message.to,
        title: name.startsWith('Fork: ') ? name : `Fork: ${name}`,
        created: now,
        updated: now,
        state: 'idle',
        unread: false,
      },
      info: {
        ...source.info,
        tasks: [],
        turns: items.filter((item) => item.kind === 'turn').length,
        tokens: { in: 0, out: 0, cached: 0 },
        cost: 0,
      },
      items: [...items, { id: `note:fork:${now}`, kind: 'notice', text: `Forked from “${name}”.` }],
      timers: [],
      serial: source.serial,
    })
    list()
  }

  function send(message: Extract<ClientMessage, { type: 'chat.send' }>) {
    let chat = chats.get(message.chat)
    const words = message.parts.map((part) => ('text' in part ? part.text : '')).join(' ')
    if (message.edit !== undefined) {
      // In place of an earlier message: the chat goes back to before it.
      if (!chat) return
      const at = chat.items.findIndex((item) => item.id === message.edit)
      if (at < 0 || chat.since) return history(chat)
      chat.items = chat.items.slice(0, at)
      chat.info = {
        ...chat.info,
        tasks: [],
        turns: chat.items.filter((item) => item.kind === 'turn').length,
      }
      history(chat)
    }
    if (!chat) {
      const now = Date.now()
      chat = {
        summary: {
          id: message.chat,
          title: words.replace(/\s+/g, ' ').trim().slice(0, 64) || 'New chat',
          cwd: message.cwd ?? '',
          ...(message.cwd ? { branch: 'main' } : {}),
          agent: 'claude',
          created: now,
          updated: now,
          state: 'idle',
          unread: false,
          ...(message.kind ? { kind: message.kind } : {}),
        },
        info: {
          setup: message.setup,
          tasks: [],
          files: [],
          turns: 0,
          worked: 0,
          tokens: { in: 0, out: 0, cached: 0 },
          cost: 0,
        },
        items: [],
        timers: [],
        serial: 0,
      }
      chats.set(message.chat, chat)
    }
    const closed = chat.items.flatMap((item): ChatEvent[] =>
      item.kind === 'wrap' && !item.closed ? [{ item: { ...item, closed: true } }] : [],
    )
    emit(chat, { info: { setup: message.setup } }, ...closed, {
      item: {
        id: `user:${++chat.serial}`,
        kind: 'user',
        at: Date.now(),
        parts: message.parts.map((part) =>
          'text' in part
            ? { text: part.text }
            : 'image' in part
              ? { image: part.image.name, ...(part.image.thumb ? { thumb: part.image.thumb } : {}) }
              : { file: part.file.name },
        ),
      },
    })
    if (chat.since) return
    run(chat, words)
  }

  window.setTimeout(list, 200)

  return (message: ClientMessage) => {
    if (message.type === 'chat.commands')
      return tell({ type: 'chat.commands', cwd: message.cwd, commands: COMMANDS })
    if (message.type === 'chat.send') return send(message)
    if (message.type === 'chat.fork') return fork(message)
    if (!('chat' in message)) return
    const chat = chats.get(message.chat)
    if (message.type === 'chat.open') {
      return tell(
        chat
          ? {
              type: 'chat.history',
              chat: message.chat,
              items: [...chat.items],
              info: { ...chat.info },
            }
          : {
              type: 'chat.history',
              chat: message.chat,
              items: [],
              info: {
                setup: { agent: 'claude', model: 'opus', effort: 'high', mode: 'ask' },
                tasks: [],
                files: [],
                turns: 0,
                worked: 0,
                tokens: { in: 0, out: 0, cached: 0 },
                cost: 0,
              },
              missing: true,
            },
      )
    }
    if (!chat) return
    switch (message.type) {
      case 'chat.stop':
        if (chat.since) finish(chat, 'stopped')
        break
      case 'chat.answer':
        if (message.always) emit(chat, { info: { setup: { ...chat.info.setup, mode: 'auto' } } })
        if (message.answers) chat.answers = message.answers
        chat.go?.(message.allow)
        break
      case 'chat.setup':
        emit(chat, { info: { setup: { ...chat.info.setup, ...message.setup } as ChatSetup } })
        break
      case 'chat.dismiss': {
        const item = chat.items.find((one) => one.id === message.item)
        if (item?.kind === 'wrap') emit(chat, { item: { ...item, closed: true } })
        break
      }
      case 'chat.rename':
        chat.summary = { ...chat.summary, title: message.title }
        list()
        break
      case 'chat.read':
        chat.summary = { ...chat.summary, unread: message.unread }
        list()
        break
      case 'chat.delete':
        chat.timers.forEach(clearTimeout)
        chats.delete(message.chat)
        list()
        break
    }
  }
}
