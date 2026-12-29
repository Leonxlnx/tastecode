import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { projectScripts as desktop } from '../../desktop/src/host/scripts'
import { projectScripts } from './terminal-scripts.js'
import { removalNote, stopPhoneWork } from './phone-work.js'
import { TerminalViews } from './terminal-views.js'
import { PushBus, type PushSocket } from './push-bus.js'

const socket = (): PushSocket => ({ OPEN: 1, readyState: 1, send: vi.fn(), terminate: vi.fn() })
const phone = () => ({ ...socket(), terminalWatches: new Set<string>() })
const scope = { owner: 'chat', folder: 'checkout', columns: 132, rows: 42 }
const status = () => ({ status: 'running' as const, output: '', outputOffset: 0, exitCode: null })

it('keeps desktop dimensions across phone open, resize, unwatch and disconnect', () => {
  const resize = vi.fn(),
    notify = vi.fn()
  const views = new TerminalViews(resize, notify, new Set())
  const window = socket(),
    a = phone(),
    b = phone()
  const id = views.open(window, scope, () => 'one')
  const small = { columns: 42, rows: 16 }
  expect(views.open(a, { ...scope, ...small }, () => 'wrong')).toBe(id)
  expect(views.watch(a, id, status)).toMatchObject({ columns: 132, rows: 42 })
  views.resize(a, id, small)
  expect(resize).not.toHaveBeenCalled()
  views.resize(window, id, { columns: 101, rows: 32 })
  expect(notify).toHaveBeenLastCalledWith(a, id, { columns: 101, rows: 32 })
  views.disconnect(a)
  expect(resize).toHaveBeenCalledTimes(1)
  expect(a.terminalWatches.size).toBe(0)
  views.watch(a, id, status)
  views.resize(a, id, small)
  views.disconnect(window)
  expect(resize).toHaveBeenLastCalledWith(id, 42, 16)
  views.watch(b, id, status)
  views.resize(b, id, { columns: 60, rows: 30 })
  expect(resize).toHaveBeenCalledTimes(2)
  views.unwatch(a, id)
  expect(resize).toHaveBeenLastCalledWith(id, 60, 30)
  views.exited(id)
  expect(b.terminalWatches.size).toBe(0)
})

it('lists only workspace tabs in this checkout and excludes reset dialogs from watch and list', () => {
  const restricted = new Set(['reset'])
  const views = new TerminalViews(vi.fn(), vi.fn(), restricted)
  const window = socket(),
    mobile = phone()
  views.open(window, scope, () => 'tab')
  views.open(window, { ...scope, terminalKey: 'secret' }, () => 'reset')
  views.open(window, { ...scope, owner: 'another', folder: 'private' }, () => 'other')
  views.open(mobile, { ...scope, script: { name: 'dev', run: 'npm run dev' } }, () => 'script')
  expect(views.list(scope.folder)).toEqual([
    { terminalId: 'tab', name: 'Shell 1', running: true },
    { terminalId: 'script', name: 'dev', run: 'npm run dev', running: true },
  ])
  const read = vi.fn(status)
  for (const id of ['reset', 'provider']) expect(() => views.watch(mobile, id, read)).toThrow()
  expect(read).not.toHaveBeenCalled()
  expect(mobile.terminalWatches.size).toBe(0)
})

it('does no serialization when every phone ignores the terminal', () => {
  const bus = new PushBus<PushSocket>()
  const toJSON = vi.fn()
  const event = { terminalId: 'other', data: 'ignored', toJSON }
  for (let i = 0; i < 2; i++) {
    bus.add({ ...phone(), accepts: () => false })
    bus.broadcast('terminal.output', event)
  }
  expect(toJSON).not.toHaveBeenCalled()
})

it('discovers the same scripts, labels, order and exclusions as the desktop Run menu', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'terminal-scripts-'))
  try {
    writeFileSync(
      join(folder, 'package.json'),
      JSON.stringify({
        packageManager: 'pnpm@10',
        scripts: { test: 'example', pretest: 'before', 'a;b': 'excluded', dev: 'serve' },
      }),
    )
    writeFileSync(join(folder, 'Makefile'), '.PHONY: build\nbuild: ## Build it\nignored:\n')
    writeFileSync(join(folder, 'pyproject.toml'), '[project.scripts]\ntool = "example:main"\n')
    writeFileSync(join(folder, 'uv.lock'), '')
    const scripts = await projectScripts(folder)
    expect(scripts).toEqual((await desktop(folder)).map(({ name, run }) => ({ name, run })))
    expect(scripts.map((item) => item.run)).toEqual([
      'pnpm run test',
      'pnpm run dev',
      'make build',
      'uv run tool',
    ])
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})

it('ignores each oversized manifest even with a valid neighbor and omits command text', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'manifest-limit-'))
  try {
    const oversized = ' '.repeat(512 * 1024)
    const manifest = JSON.stringify({ scripts: { dev: 'private command' } })
    const python = '[project.scripts]\ntool = "private:main"\n'
    writeFileSync(join(folder, 'uv.lock'), '')
    writeFileSync(join(folder, 'package.json'), manifest + oversized)
    writeFileSync(join(folder, 'pyproject.toml'), python)
    expect(await projectScripts(folder)).toEqual([{ name: 'tool', run: 'uv run tool' }])
    writeFileSync(join(folder, 'pyproject.toml'), python + oversized)
    writeFileSync(join(folder, 'package.json'), manifest)
    writeFileSync(join(folder, 'Makefile'), 'build: ## private text\n' + oversized)
    expect(await projectScripts(folder)).toEqual([{ name: 'dev', run: 'npm run dev' }])
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})

it('counts live shells and scripts across reconnects, excluding desktop tabs and reattachments', () => {
  const views = new TerminalViews(vi.fn(), vi.fn(), new Set())
  const open = (deviceId: string, i: number) =>
    views.open(
      { ...phone(), deviceId },
      { ...scope, terminalKey: deviceId + i },
      () => deviceId + i,
    )
  for (const id of ['a', 'b', 'c']) {
    for (let i = 0; i < 8; i++) open(id, i)
    expect(open(id, 0)).toBe(id + '0')
    expect(() => open(id, 8)).toThrow('Close a terminal')
  }
  expect(() => open('d', 0)).toThrow('Close a terminal')
  expect(views.open(socket(), scope, () => 'desktop')).toBe('desktop')
  views.closing('a0')
  expect(() => open('d', 0)).toThrow('Close a terminal')
  views.exited('a0')
  expect(open('d', 0)).toBe('d0')
})

it('keeps work on disconnect and stops only the starter’s tabs even after desktop use', async () => {
  const views = new TerminalViews(vi.fn(), vi.fn(), new Set())
  const linked = { ...phone(), deviceId: 'one' }
  views.open(linked, scope, () => 'shell')
  views.open(linked, { ...scope, script: { name: 'dev', run: 'npm run dev' } }, () => 'script')
  views.open({ ...phone(), deviceId: 'two' }, { ...scope, owner: 'different' }, () => 'other')
  views.disconnect(linked)
  expect(views.open(socket(), scope, () => 'wrong')).toBe('shell')
  const tabs = views.startedBy('one')
  expect(removalNote([], 0)).toBeUndefined()
  expect(removalNote(tabs, 1)).toBe(
    'This stops its terminals and scripts and pauses its schedules.',
  )
  const stop = vi.fn().mockRejectedValueOnce(Error('failed')).mockResolvedValue(undefined)
  const pause = vi.fn()
  expect(await stopPhoneWork(tabs, stop, pause)).toBe(
    'Phone removed. Could not confirm that Shell 1 stopped.',
  )
  expect(stop.mock.calls).toEqual([['shell'], ['script']])
  expect(pause).toHaveBeenCalledOnce()
  expect(JSON.stringify(views.list(scope.folder))).not.toContain('deviceId')
})

it('names the opener relative to the viewer without transferring ownership on watch', () => {
  const views = new TerminalViews(vi.fn(), vi.fn(), new Set())
  const me = { ...phone(), deviceId: 'one' }
  const other = { ...phone(), deviceId: 'two' }
  views.open(socket(), scope, () => 'desktop')
  views.open(me, { ...scope, terminalKey: 'a' }, () => 'mine')
  views.open(other, { ...scope, terminalKey: 'b' }, () => 'theirs')
  views.watch(me, 'theirs', status)
  const tabs = views.list(scope.folder, {
    id: 'one',
    nameOf: (id) => (id === 'two' ? 'Studio' : undefined),
  })
  expect(tabs.map((tab) => tab.openedOn)).toEqual([
    { kind: 'computer' },
    { kind: 'here' },
    { kind: 'phone', name: 'Studio' },
  ])
  expect(JSON.stringify(tabs)).not.toContain('two')
  expect(views.list(scope.folder)[0]).not.toHaveProperty('openedOn')
})

it('keeps setup terminals private even if another phone knows the tab ID', () => {
  const views = new TerminalViews(vi.fn(), vi.fn(), new Set())
  const owner = { ...phone(), deviceId: 'one' }
  const other = { ...phone(), deviceId: 'two' }
  views.open(owner, { ...scope, folder: '', owner: 'setup' }, () => 'login')
  expect(views.known('login', 'two')).toBe(false)
  expect(() => views.watch(other, 'login', status)).toThrow('not available')
  expect(views.watch(owner, 'login', status)).toMatchObject({ status: 'running' })
})
