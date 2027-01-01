import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import type { Item } from '@harness/contracts'
import {
  changedFiles,
  fileBody,
  didWhat,
  doingNow,
  stepBody,
  stepViews,
  took,
  toolSteps,
} from './steps'
import { toolRows } from '../../../ui/src/engine/chat/items'
import { doingOf } from '../../../ui/src/engine/chat/words'
import { summary } from '../../../ui/src/chat/work-summary'
import { workView } from './automation'
import { agentList } from './changes'
import { buildRows, rowView } from './thread'
import { ThreadModel } from '../state/thread-model'

// Compile only the named desktop declarations. Importing the React views boots the desktop host.
function desktop(file: string, names: string[]) {
  const path = join(import.meta.dirname, '../../../ui/src/chat', file)
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest)
  const declarations = source.statements.filter((node) => {
    if (ts.isFunctionDeclaration(node)) return names.includes(node.name?.text ?? '')
    return (
      ts.isVariableStatement(node) &&
      node.declarationList.declarations.some((d) => names.includes(d.name.getText(source)))
    )
  })
  expect(declarations.length).toBe(names.length)
  const js = ts.transpile(declarations.map((d) => d.getText(source)).join('\n'), {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  })
  const result: Record<string, (arg: unknown) => string> = {}
  new Function('exports', js)(result)
  return result
}
/** What the desktop says of a step under way, as the phone hears it. */
const desktopDoing = (step: Item) => doingOf(toolRows(step.id, step, folder).at(-1)!, folder)
const item = (id: string, fields: Partial<Item> = {}): Item => ({
  id,
  turnId: 't',
  createdAt: 1000,
  status: 'completed',
  type: 'command',
  command: 'npm test',
  ...fields,
})
const folder = '/private/checkout'
const read = item('r', {
  type: 'tool_call',
  text: 'Read\n{"file_path":"/private/checkout/src/app.ts"}\n1\tone\n2\ttwo',
})
const edit = item('e', {
  type: 'file_change',
  path: folder + '/src/app.ts',
  text: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-one\n+two',
})
const helper = item('helper', {
  type: 'tool_call',
  subagent: { id: 'kid', state: 'completed', name: 'Review', summary: 'Clean' },
})

describe('desktop step wording', () => {
  it('keeps helper facts beside the step and opens its report', () => {
    const row = item('agent', {
      type: 'tool_call',
      subagent: {
        id: 'kid',
        state: 'completed',
        name: 'general-purpose',
        toolUses: 2,
        tokens: 35959,
        durationMs: 14878,
        summary: '.card: 18px',
      },
    })
    expect(stepViews(row, folder)[0]).toMatchObject({
      helperId: 'kid',
      note: 'general-purpose · 2 tools · 36k tokens · 15s',
      opens: true,
    })
    expect(stepBody(row, 'agent', folder)?.output).toBe('.card: 18px')
  })

  it('keeps only the latest check per agent below the answer it checked', () => {
    const model = new ThreadModel()
    const answer = item('answer', { type: 'message', role: 'assistant', text: 'Ready' })
    const check = (id: string, summary: string) =>
      item(id, {
        type: 'tool_call',
        subagent: {
          id,
          state: 'completed',
          check: true,
          provider: 'claude-code',
          summary,
          durationMs: 23552,
        },
      })
    for (const step of [
      answer,
      item('other', { turnId: 'next', type: 'message', role: 'user' }),
      check('first', 'Remove the unused import.'),
      check('second', 'No problems found.'),
    ])
      model.apply({ type: 'item.completed', item: step })
    const view = model.view()
    const rows = buildRows(view).map((row) => rowView(row, view, folder))
    expect(rows.map((row) => row.key)).toEqual(['answer', 'second', 'other'])
    expect(rows[1]).toMatchObject({ text: '**Claude Code found no problems**\n\n24s' })
  })

  it('runs the same examples through both renderers', () => {
    const time = desktop('store.ts', ['took']).took!
    for (const ms of [0, 1500, 59000, 60000, 199000, 2838000, 3600000, 87000000])
      expect(took(ms)).toBe(time(ms))
    const write = item('write', {
      type: 'file_change',
      path: 'src/new.ts',
      text: 'diff --git a/src/new.ts b/src/new.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/new.ts\n@@ -0,0 +1 @@\n+new',
    })
    const search = item('search', { type: 'tool_call', text: 'Grep\n{"pattern":"forecast"}' })
    const web = item('web', { type: 'tool_call', text: 'WebSearch\n{"query":"forecast"}' })
    const failed = item('failed', { exitCode: 1 })
    const interrupted = new ThreadModel()
    interrupted.apply({
      type: 'turn.started',
      turn: { id: 't', threadId: 'chat', status: 'running', createdAt: 1000 },
    })
    interrupted.apply({ type: 'item.started', item: item('stopped', { status: 'started' }) })
    interrupted.apply({
      type: 'turn.completed',
      turnId: 't',
      status: 'interrupted',
      completedAt: 2000,
    })
    const stopped = interrupted.view().items[0]!
    const check = item('check', {
      type: 'tool_call',
      subagent: { id: 'check', state: 'completed', check: true },
    })
    const mixed = [
      read,
      write,
      edit,
      edit,
      failed,
      stopped,
      helper,
      search,
      web,
      item('other', { type: 'unknown' }),
    ]
    expect(didWhat(toolSteps(mixed, folder))).toBe(
      'Read 1 file, wrote 1, edited 1, searched once, ran 2 commands, went online once, started 1 subagent, used 1 other tool, 1 failed',
    )
    // mirror.heard routes a check to the turn's results before the desktop counts tools.
    for (const turn of [
      [],
      [check],
      [helper, check],
      [failed],
      [stopped],
      [read, write, edit],
      [web, search],
      mixed,
    ]) {
      const desktopSteps = turn.flatMap((step) =>
        step.subagent?.check ? [] : toolRows(step.id, step, folder),
      )
      expect(didWhat(toolSteps(turn, folder))).toBe(summary(desktopSteps))
    }
  })

  it('keeps a late check with its result, outside the work and helper list', () => {
    const model = new ThreadModel()
    model.apply({
      type: 'turn.started',
      turn: { id: 't', threadId: 'chat', status: 'running', createdAt: 1000 },
    })
    for (const step of [
      item('prompt', { type: 'message', role: 'user', text: 'Check weather' }),
      read,
      helper,
      item('answer', { type: 'message', role: 'assistant', text: 'Done' }),
    ]) {
      model.apply({ type: 'item.completed', item: step })
    }
    model.apply({ type: 'turn.completed', turnId: 't', status: 'completed', completedAt: 19000 })
    const rows = () => buildRows(model.view()).map((row) => rowView(row, model.view(), folder))
    const before = rows()
    const check = { id: 'check', state: 'completed', check: true, summary: 'Looks good' } as const
    model.apply({
      type: 'item.completed',
      item: item('late', { createdAt: 4_000_000, type: 'tool_call', subagent: check }),
    })
    const view = model.view()
    expect(rows().slice(0, -1)).toEqual(before)
    expect(rows().at(-1)).toMatchObject({
      kind: 'assistant',
      check: { action: 'Send to the agent' },
      text: expect.stringContaining('Looks good'),
    })
    expect(rows()[1]).toMatchObject({ summary: 'Worked for 18s · Read 1 file, started 1 subagent' })
    expect(
      agentList([{ itemId: 'late', createdAt: 4_000_000, subagent: check }], view.items, true).map(
        (agent) => agent.id,
      ),
    ).toEqual(['kid'])
    expect(agentList([], view.items, true).map((agent) => agent.id)).toEqual(['kid'])
    expect(workView(view, [], null).checks).toMatchObject([
      { id: 'late', detail: 'Check weather\nLooks good' },
    ])
  })

  it('keeps a plan visible without counting it as a tool', () => {
    const plan = item('plan', { type: 'plan', text: 'Review the weather.' })
    const view = { ...new ThreadModel().view(), items: [plan] }
    expect(toolSteps([plan], folder)).toEqual([])
    expect(rowView(buildRows(view)[0]!, view)).toMatchObject({ kind: 'assistant', text: plan.text })
  })
  it('keeps command output out of the list and reads files relative to the checkout', () => {
    expect(stepViews(read, folder)[0]).toMatchObject({ title: 'Read', detail: 'app.ts' })
    expect(stepBody({ ...read, text: read.text + '\n3\t' }, 'r', folder)?.lines?.at(-1)).toEqual({
      n: '3',
      text: '',
    })
    expect(stepBody(read, 'r', folder)).toMatchObject({
      whole: 'src/app.ts',
      lines: [
        { n: '1', text: 'one' },
        { n: '2', text: 'two' },
      ],
    })
    expect(stepBody(edit, 'e', folder)?.patch).toEqual([
      { n: '1', kind: 'removed', text: 'one' },
      { n: '1', kind: 'added', text: 'two' },
    ])
    expect(changedFiles([edit, edit], folder)).toMatchObject([
      { path: 'src/app.ts', added: 2, removed: 2 },
    ])
    expect(fileBody([edit, edit], 'src/app.ts', folder)?.patch?.map((line) => line.kind)).toEqual([
      'removed',
      'added',
      'gap',
      'removed',
      'added',
    ])
    expect(fileBody([edit], 'src/other.ts', folder)).toBeNull()
    expect(stepViews(helper, folder)[0]).toMatchObject({ icon: 'agent', helperId: 'kid' })
    const css = item('css', {
      type: 'file_change',
      path: 'a.css',
      text: '--- a/a.css\n+++ b/a.css\n@@ -1 +1 @@\n-.card { padding: 16px; }\n+.card { padding: 18px; }',
    })
    expect(stepBody(css, 'css', folder)?.patch?.map((line) => line.marks)).toEqual([
      [[17, 21]],
      [[17, 21]],
    ])
    const command = item('c', { command: 'vitest', durationMs: 2000, text: 'all good' })
    expect(stepViews(command, folder)[0]).toMatchObject({
      detail: 'vitest',
      note: 'Passed',
      time: '2s',
    })
    expect(JSON.stringify(stepViews(command, folder))).not.toContain('all good')
    expect(stepBody(command, 'c', folder)?.output).toBe('all good')
    expect(stepBody(command, 'gone', folder)).toBeNull()
  })
  it.each([
    ['L=com.example.job; launchctl print "$L" 2>/dev/null', 'launchctl print "$L"'],
    ['P=~/Library/job.plist\nplutil -p "$P"', 'plutil -p "$P"'],
    ['env MODE="first pass" /bin/zsh -lc \'cd "My Folder" && npm test\'', 'npm test'],
    ['cmd.exe /d /s /c "cd /d C:\\repo && npm test"', 'npm test'],
    ['export FLAG=one; cd src; PATH=$PATH rg --files | head', 'rg --files', 'Listing files'],
  ])('keeps shell setup inside the opened command for %s', (command, label, doing?: string) => {
    const live = item('live', { status: 'started', command, text: 'result' })
    expect(doingNow([live], folder)).toBe(doing ?? 'Running ' + label)
    expect(stepViews(live, folder)[0]).toMatchObject({ title: 'Run', detail: label, opens: true })
    expect(stepBody(live, 'live', folder)).toMatchObject({
      whole: command,
      abbreviated: true,
      output: 'result',
    })
  })

  it('prefers a description to a command and keeps the original available', () => {
    const live = item('call', {
      status: 'started',
      type: 'tool_call',
      text: 'Bash\n{"command":"MODE=dev npm test","description":"Check the login form"}',
    })
    expect(doingNow([live], folder, desktopDoing(live))).toBe('Check the login form')
    expect(stepViews(live, folder)[0]).toMatchObject({
      title: 'Check the login form',
      detail: null,
      mono: false,
    })
    expect(stepBody(live, 'call', folder)?.whole).toBe('MODE=dev npm test')
    expect(doingNow([item('x', { status: 'started', command: 'L=long.label' })], folder)).toBe(
      'Running a command',
    )
  })

  it('keeps the active command readable after a parallel read ends', () => {
    const live = item('slow', { status: 'started', command: 'MODE=sample; sleep 40' })
    expect(doingNow([live, read], folder, desktopDoing(live))).toBe('Waiting 40 seconds')
    expect(doingNow([live, read], folder, 'Check the setup')).toBe('Check the setup')
  })

  it('leaves the opening words in place and keeps one fold throughout the turn', () => {
    const view = {
      ...new ThreadModel().view(),
      running: true,
      activeTurnId: 't',
      turnStarted: { t: 1000 },
      items: [
        item('u', { type: 'message', role: 'user', text: 'Go' }),
        item('reply', { type: 'message', role: 'assistant', text: 'Looking.' }),
        ...Array.from({ length: 400 }, (_, i) => item(String(i))),
        item('live', { status: 'started', text: 'before\nlatest' }),
      ],
    }
    const rows = buildRows(view)
    expect(rows.map((row) => row.key)).toEqual(['u', 'reply', 'work:t'])
    expect(rowView(rows[2]!, view)).toMatchObject({
      summary: 'Running npm test',
      stepStartedAt: 1000,
    })
    expect(doingNow(view.items, folder)).toContain('npm test')
    expect(JSON.stringify(stepViews(view.items.at(-1)!, folder))).not.toContain('latest')
    expect(stepBody(view.items.at(-1)!, 'live', folder)?.output).toBe('before\nlatest')
    const done = {
      ...view,
      running: false,
      turnStatus: { t: 'completed' as const },
      turnEnded: { t: 19000 },
    }
    expect(buildRows(done).map((r) => r.key)).toEqual(['u', 'reply', 'work:t'])
    expect(rowView(buildRows(done)[2]!, done)).toMatchObject({
      summary: 'Worked for 18s · Ran 401 commands',
    })
  })
  it.each(['interrupted', 'failed', 'completed'] as const)(
    'shows a %s turn with no steps',
    (status) => {
      const view = {
        ...new ThreadModel().view(),
        items: [item('u', { type: 'message', role: 'user' })],
        turnStarted: { t: 0 },
        turnEnded: { t: 3000 },
        turnStatus: { t: status },
      }
      expect(rowView(buildRows(view)[1]!, view)).toMatchObject({
        summary:
          status === 'failed'
            ? 'Failed after 3s'
            : status === 'completed'
              ? 'Worked for 3s'
              : 'Stopped early after 3s',
        runs: [],
      })
    },
  )
})
