/**
 * `?chats=answers`: one chat of short replies, to look at what an agent can draw next to each
 * other: tiles of different make, one visual alone, buttons, and a reply that needs none.
 */
import type { DemoTurn } from './demo-data.js'

const HOUR = 3_600_000
const draw = (spec: unknown) => '```visual\n' + JSON.stringify(spec) + '\n```'

const REPLIES = (now: number): readonly (readonly [prompt: string, ...reply: string[]])[] => [
  ['What does the dot next to a chat mean?', 'It has an answer you have not read yet.'],
  [
    'Did the cache help?',
    'Yes, most of all in search.',
    draw({
      type: 'delta',
      title: 'Time to first result',
      items: [
        ['Search', 840, 190, 'ms'],
        ['Product page', 410, 260, 'ms'],
        ['Checkout', 320, 300, 'ms'],
      ],
      better: 'lower',
      note: 'Median of 200 requests each',
    }),
  ],
  [
    'How was the week?',
    'Your best one so far, mostly from search.',
    draw({
      type: 'mix',
      items: [
        {
          type: 'stats',
          items: [['Orders', 1284, '+18%', [820, 910, 1010, 1180, 1284], 'higher']],
        },
        {
          type: 'donut',
          title: 'Where they came from',
          items: [
            ['Search', 58],
            ['Newsletter', 27],
            ['Friends', 15],
          ],
          unit: '%',
        },
        {
          type: 'columns',
          title: 'Orders a day',
          items: [
            ['Mon', 142],
            ['Tue', 168],
            ['Wed', 155],
            ['Thu', 201],
            ['Fri', 236],
            ['Sat', 214],
            ['Sun', 168],
          ],
        },
      ],
    }),
  ],
  [
    'Why is the build red?',
    'One test fails on Windows: it expects a slash in a path. The app itself is fine.',
    draw({
      type: 'checks',
      items: [
        ['Types', 'pass'],
        ['Tests on macOS', 'pass'],
        ['Tests on Windows', 'fail', 'paths.test.ts'],
      ],
      do: ['Fix it'],
    }),
  ],
  [
    'SQLite or Postgres?',
    'SQLite. You have one server, and nothing else to look after.',
    draw({
      type: 'compare',
      cols: ['SQLite', 'Postgres'],
      rows: [
        ['Runs inside the app', true, false],
        ['Several servers', false, true],
        ['Backup', 'one file', 'a dump'],
      ],
      do: ['Take SQLite', 'Take Postgres'],
    }),
  ],
  [
    'Is the update ready?',
    'Yes, you can install it now.',
    draw({
      type: 'mix',
      items: [
        {
          type: 'headline',
          head: 'Memory is in, and the keyboard stays yours.',
          text: 'Syntax closes for about 5 minutes. Your chats go on by themselves.',
        },
        {
          type: 'checks',
          items: [
            ['Tests', 'pass'],
            ['Update rehearsed', 'pass'],
            ['Memory with real agents', 'skip', 'not tried'],
          ],
        },
        {
          type: 'countdown',
          title: 'Connections',
          until: new Date(now + 27 * HOUR + 40 * 60_000).toISOString(),
          from: new Date(now - 140 * HOUR).toISOString(),
          label: 'until I go on with it',
        },
      ],
      do: ['Install it', 'Later'],
    }),
  ],
]

export const answerTurns = (now: number): DemoTurn[] =>
  REPLIES(now).map(([prompt, ...reply], i, all) => ({
    prompt,
    agoMs: (all.length - i) * 7 * 60_000,
    durationMs: 9_000 + i * 4_000,
    items: [
      { type: 'message', role: 'assistant', phase: 'final_answer', text: reply.join('\n\n') },
    ],
  }))
