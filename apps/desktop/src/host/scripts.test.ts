import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canCreateSymlinks } from '@harness/proc/symlink.test-support'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeTargets,
  packageScripts,
  projectScripts,
  pythonScripts,
  terminalCommand,
} from './scripts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile), stat: vi.fn(actual.stat) }
})

const names = (scripts: { name: string }[]) => scripts.map((one) => one.name)

describe('the scripts of a package.json', () => {
  it('are those a person runs, in their own order', () => {
    const scripts = {
      dev: 'vite --host 127.0.0.1',
      prepare: 'husky',
      pretest: 'tsc -b',
      test: 'vitest run',
      'test:e2e': 'playwright test',
      preview: 'vite preview',
      postinstall: 'node patch.js',
    }
    expect(packageScripts(JSON.stringify({ scripts }), 'pnpm')).toEqual([
      { name: 'dev', run: 'pnpm run dev', does: 'vite --host 127.0.0.1' },
      { name: 'test', run: 'pnpm run test', does: 'vitest run' },
      { name: 'test:e2e', run: 'pnpm run test:e2e', does: 'playwright test' },
      { name: 'preview', run: 'pnpm run preview', does: 'vite preview' },
    ])
  })

  it('leave out a name a shell would read as more than a name', () => {
    const scripts = { 'a & calc': 'x', '$(id)': 'x', '-rf': 'x', 'two words': 'x', ok: 'x' }
    expect(names(packageScripts(JSON.stringify({ scripts }), 'npm'))).toEqual(['ok'])
  })

  it('are none where there are none', () => {
    expect(packageScripts('{}', 'npm')).toEqual([])
    expect(packageScripts('{"scripts":["dev"]}', 'npm')).toEqual([])
  })
})

describe('the targets of a Makefile', () => {
  it('are the ones it calls phony, with what they say of themselves', () => {
    const text = [
      'CC := gcc',
      'PATHS ::= a:b',
      '.PHONY: build \\',
      '  test',
      'build: main.o ## Compile everything',
      '\tcc: not a rule',
      'main.o: main.c',
      'test:: build',
      'install: build',
    ].join('\n')
    expect(makeTargets(text)).toEqual([
      { name: 'build', run: 'make build', does: 'Compile everything' },
      { name: 'test', run: 'make test' },
    ])
  })

  it('without any phony one, are those that look like no file', () => {
    const text = [
      'ifeq ($(HOME),C:/x)',
      'export PATH',
      'all: out/app',
      'out/app: app.c',
      '%.o: %.c',
      '$(OBJ): x',
      'lint test: all',
    ].join('\r\n')
    expect(names(makeTargets(text))).toEqual(['all', 'lint', 'test'])
  })
})

describe('the commands of a pyproject.toml', () => {
  it('are those of its scripts tables', () => {
    const text = [
      '[project]',
      'name = "shop"',
      '[project.scripts]',
      'shop = "shop.cli:main"',
      '# old = "x"',
      '"shop-admin" = "shop.admin:main"',
      '[tool.pdm.scripts]',
      '_.env_file = ".env"',
      'start = {cmd = "flask run"}',
      '[tool.ruff]',
      'line-length = 100',
    ].join('\n')
    expect(pythonScripts(text, 'uv')).toEqual([
      { name: 'shop', run: 'uv run shop' },
      { name: 'shop-admin', run: 'uv run shop-admin' },
      { name: 'start', run: 'uv run start' },
    ])
  })
})

describe('the scripts of a folder', () => {
  let folder: string
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'scripts-'))
  })
  afterEach(() => rmSync(folder, { recursive: true, force: true }))
  const put = (name: string, text: string) => writeFileSync(join(folder, name), text)
  const runs = async (at = folder) => (await projectScripts(at)).map((one) => one.run)

  it('come from all three files, each run by its own tool', async () => {
    put('package.json', '{"scripts":{"dev":"vite"}}')
    put('yarn.lock', '')
    put('Makefile', 'build:\n\tcc\n')
    put('pyproject.toml', '[project.scripts]\nshop = "shop:main"\n')
    put('uv.lock', '')
    expect(await runs()).toEqual(['yarn run dev', 'make build', 'uv run shop'])
  })

  it('run with the package manager of the workspace, and no further up', async () => {
    mkdirSync(join(folder, '.git'))
    mkdirSync(join(folder, 'apps', 'web'), { recursive: true })
    put('pnpm-lock.yaml', '')
    put('apps/web/package.json', '{"scripts":{"dev":"vite"}}')
    expect(await runs(join(folder, 'apps', 'web'))).toEqual(['pnpm run dev'])
    mkdirSync(join(folder, 'apps', 'web', '.git'))
    put('apps/web/package.json', '{"scripts":{"start":"vite"}}')
    expect(await runs(join(folder, 'apps', 'web'))).toEqual(['npm run start'])
  })

  it('are read again only once a file changed', async () => {
    const at = new Date(1_700_000_000_000)
    put('package.json', '{"scripts":{"one":"x"}}')
    utimesSync(join(folder, 'package.json'), at, at)
    const first = await projectScripts(folder)
    expect(await projectScripts(folder)).toBe(first)
    put('package.json', '{"scripts":{"two":"x"}}')
    expect(await runs()).toEqual(['npm run two'])
    put('bun.lock', '')
    expect(await runs()).toEqual(['bun run two'])
  })

  it.skipIf(!canCreateSymlinks())(
    'are read through a link on this computer, never through one to another',
    async () => {
      const share =
        process.platform === 'win32'
          ? '\\\\no-such-host.invalid\\share'
          : '/net/no-such-host.invalid/share'
      mkdirSync(join(folder, 'shared'))
      put(join('shared', 'package.json'), '{"scripts":{"dev":"vite"},"packageManager":"pnpm@10"}')
      symlinkSync(join('shared', 'package.json'), join(folder, 'package.json'), 'file')
      const away = join(folder, 'pyproject.toml')
      symlinkSync(join(share, 'pyproject.toml'), away, 'file')
      vi.mocked(readFile).mockClear()
      vi.mocked(stat).mockClear()

      expect(await runs()).toEqual(['pnpm run dev'])
      const looked = [readFile, stat].flatMap((one) => vi.mocked(one).mock.calls.map(([at]) => at))
      expect(looked).toContain(join(folder, 'package.json'))
      expect(looked).not.toContain(away)
    },
  )

  it('are none in a folder without any, or with a file that is broken', async () => {
    expect(await runs()).toEqual([])
    put('package.json', '{"scripts":')
    put('Makefile', 'build:\n')
    expect(await runs()).toEqual(['make build'])
    expect(await runs(join(folder, 'gone'))).toEqual([])
  })
})

describe('a terminal that runs a script', () => {
  it('goes through cmd on Windows and the user’s own shell elsewhere', () => {
    const [file, args] = terminalCommand('pnpm run dev', 'pwsh.exe', 'win32')
    expect(file).toMatch(/cmd\.exe$/i)
    expect(args).toBe('/d /s /v:off /c "pnpm run dev"')
    expect(terminalCommand('make build', '/bin/zsh', 'linux')).toEqual([
      '/bin/zsh',
      ['-l', '-i', '-c', 'make build'],
    ])
  })

  it.runIf(process.platform === 'win32')('ends with the script’s own exit code', () => {
    const [file, args] = terminalCommand('node -e process.exit(3)', '')
    const ended = spawnSync(file, [args as string], { windowsVerbatimArguments: true })
    expect(ended.status).toBe(3)
  })
})
