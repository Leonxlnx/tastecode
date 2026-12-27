import type { Item } from '@harness/contracts'

/**
 * Turns the design sandbox plays when a prompt begins with one of these words, for the moments
 * its ordinary answer never shows: many steps, an ask, a question, a failure, text that comes
 * in bursts.
 */
export type ScenePart =
  | { think: string }
  | { say: string; bursts?: true }
  | { step: Partial<Item> & Pick<Item, 'type'>; ms: number; done?: Partial<Item> }
  | { ask: string; output: string }
  | { question: string; options: { label: string; description: string }[] }
  | { fail: string }

export const DEMO_SCENES = ['tools', 'approve', 'question', 'fail', 'bursts'] as const
export type DemoScene = (typeof DEMO_SCENES)[number]

export const sceneOf = (prompt: string): DemoScene | undefined =>
  DEMO_SCENES.find((name) => prompt.trim().toLowerCase().startsWith(`${name}:`))

const command = (text: string, output: string, ms: number, exitCode = 0): ScenePart => ({
  step: { type: 'command', command: text },
  ms,
  done: { text: output, exitCode, durationMs: ms },
})

const tool = (
  name: string,
  args: Record<string, string>,
  output: string,
  ms: number,
): ScenePart => {
  const call = `${name}\n${JSON.stringify(args)}`
  return { step: { type: 'tool_call', text: call }, ms, done: { text: `${call}\n${output}` } }
}

const edit = (path: string, added: string[], removed: string[], ms: number): ScenePart => ({
  step: { type: 'file_change', path },
  ms,
  done: {
    path,
    linesAdded: added.length,
    linesRemoved: removed.length,
    text: [
      `diff --git a/${path} b/${path}`,
      `--- a/${path}`,
      `+++ b/${path}`,
      `@@ -8,${removed.length + 2} +8,${added.length + 2} @@`,
      ' export function flush(doc: string) {',
      ...removed.map((line) => `-${line}`),
      ...added.map((line) => `+${line}`),
      ' }',
      '',
    ].join('\n'),
  },
})

const READS = ['store.ts', 'drafts.ts', 'sync.ts', 'conflict.tsx', 'editor.tsx', 'version.ts']

export function scenePartsOf(scene: DemoScene, specimen: string): ScenePart[] {
  if (scene === 'bursts') return [{ say: specimen, bursts: true }]
  if (scene === 'fail')
    return [
      { say: 'I will run the end-to-end tests first.' },
      command('pnpm test:e2e drafts', 'Error: browser exited before the first page', 900, 1),
      { fail: 'The connection to the model was lost. Nothing you wrote is gone.' },
    ]
  if (scene === 'approve')
    return [
      { say: 'The change is ready. It needs a new table first.' },
      { ask: 'pnpm db:migrate --name drafts', output: 'Applied 1 migration' },
      { say: 'The table is there, and the drafts are written to it.' },
    ]
  if (scene === 'question')
    return [
      { say: 'Drafts can be kept in two places, and it changes what happens offline.' },
      {
        question: 'Where should drafts be kept?',
        options: [
          { label: 'On this computer', description: 'Works offline, stays on one device' },
          { label: 'On the server', description: 'On every device, needs a connection' },
        ],
      },
      { say: 'I kept drafts on this computer. It is the choice that is easy to change later.' },
    ]
  return [
    { think: 'Drafts live in the store. I will read the save path first, then change the flush.' },
    { say: 'I will look at how the editor saves today.' },
    ...READS.map((file) =>
      tool('Read', { file_path: `src/${file}` }, `// ${file}\nexport {}`, 260),
    ),
    tool('Grep', { pattern: 'flush', path: 'src' }, 'src/store.ts:41\nsrc/drafts.ts:12', 420),
    { say: 'The store writes on blur only. I will queue each change and flush it off the frame.' },
    edit(
      'src/drafts.ts',
      ['  queue.set(doc, Date.now())', '  schedule(() => write(doc))'],
      ['  write(doc)'],
      700,
    ),
    edit('src/store.ts', ['  flush(doc)'], ['  save(doc)', '  notify()'], 600),
    command('pnpm typecheck', 'src/store.ts(44,3): error TS2304: Cannot find name', 900, 1),
    edit('src/store.ts', ['  notify(doc)'], [], 500),
    command('pnpm typecheck', 'Done in 3.1s', 800),
    command('pnpm vitest run drafts', ' ✓ drafts.test.ts (12 tests) 412ms', 1300),
    {
      say: 'Drafts are now written every 400 ms, off the typing path.\n\n- `src/drafts.ts` queues each change and writes the last one.\n- `src/store.ts` no longer waits for the write.\n\nThe types and the 12 draft tests pass.',
    },
  ]
}

/** Text as an agent hands it over: a few words, then nothing for a while, then many at once. */
export function burstsOf(text: string): { text: string; wait: number }[] {
  const out: { text: string; wait: number }[] = []
  const sizes = [6, 18, 3, 44, 11, 27, 90, 8, 33, 5, 61, 14]
  const waits = [30, 90, 16, 140, 45, 70, 180, 20, 110, 16, 150, 60]
  for (let at = 0, i = 0; at < text.length; i += 1) {
    const size = sizes[i % sizes.length]!
    out.push({ text: text.slice(at, at + size), wait: waits[(i * 5) % waits.length]! })
    at += size
  }
  return out
}
