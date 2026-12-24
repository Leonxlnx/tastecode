import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isInstalled, locateCommand, runCli, setCommandOverride } from './cli.js'
import { desktopPath } from './desktop-path.js'
import { runGit } from './git.js'

const roots: string[] = []
const overrides: string[] = []

afterEach(() => {
  for (const command of overrides.splice(0)) setCommandOverride(command, undefined)
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function tempHome(prefix = 'harness-s085-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  roots.push(dir)
  return dir
}

function writeExecutable(folder: string, name: string): string {
  mkdirSync(folder, { recursive: true })
  const file = path.join(folder, name)
  writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  chmodSync(file, 0o755)
  return file
}

describe('S085 desktopPath conventional directories and bare-PATH ordering', () => {
  const DOCK_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'

  it('includes pnpm 10 & 11, custom npm prefix, mise, and fnm conventional folders on macOS', () => {
    const home = '/Users/s085-tester'
    const entries = desktopPath(DOCK_PATH, { platform: 'darwin', home, env: {} }).split(':')

    expect(entries).toContain(path.posix.join(home, 'Library', 'pnpm', 'bin'))
    expect(entries).toContain(path.posix.join(home, 'Library', 'pnpm'))
    expect(entries).toContain(path.posix.join(home, '.npm-global', 'bin'))
    expect(entries).toContain(path.posix.join(home, '.local', 'share', 'mise', 'shims'))
    expect(entries).toContain(
      path.posix.join(home, 'Library', 'Application Support', 'fnm', 'aliases', 'default', 'bin'),
    )
    expect(entries).toContain(
      path.posix.join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    )
    expect(entries).toContain(path.posix.join(home, '.fnm', 'aliases', 'default', 'bin'))
    expect(entries).toContain(path.posix.join(home, '.claude', 'local'))
  })

  it('includes Linux pnpm, mise, fnm, and custom npm prefix folders', () => {
    const home = '/home/s085-tester'
    const entries = desktopPath(DOCK_PATH, { platform: 'linux', home, env: {} }).split(':')

    expect(entries).toContain(path.posix.join(home, '.local', 'share', 'pnpm'))
    expect(entries).toContain(path.posix.join(home, '.local', 'share', 'pnpm', 'bin'))
    expect(entries).toContain(path.posix.join(home, '.npm-global', 'bin'))
    expect(entries).toContain(path.posix.join(home, '.local', 'share', 'mise', 'shims'))
    expect(entries).toContain(
      path.posix.join(home, '.local', 'share', 'fnm', 'aliases', 'default', 'bin'),
    )
  })

  it('puts user and Homebrew folders before /usr/bin on a bare macOS Dock PATH', () => {
    const home = '/Users/s085-tester'
    const entries = desktopPath(DOCK_PATH, { platform: 'darwin', home, env: {} }).split(':')

    const usrBin = entries.indexOf('/usr/bin')
    const homebrew = entries.indexOf('/opt/homebrew/bin')
    const usrLocal = entries.indexOf('/usr/local/bin')
    const localBin = entries.indexOf(path.posix.join(home, '.local', 'bin'))

    expect(usrBin).toBeGreaterThan(-1)
    expect(homebrew).toBeGreaterThan(-1)
    expect(usrLocal).toBeGreaterThan(-1)
    expect(localBin).toBeGreaterThan(-1)
    expect(homebrew).toBeLessThan(usrBin)
    expect(usrLocal).toBeLessThan(usrBin)
    expect(localBin).toBeLessThan(usrBin)
  })

  it('preserves inherited PATH order when launched from a terminal with custom entries', () => {
    const home = '/Users/s085-tester'
    const terminalPath = '/usr/bin:/custom/tools/bin:/bin'
    const entries = desktopPath(terminalPath, { platform: 'darwin', home, env: {} }).split(':')

    expect(entries.slice(0, 3)).toEqual(['/usr/bin', '/custom/tools/bin', '/bin'])
    expect(entries.indexOf('/opt/homebrew/bin')).toBeGreaterThan(entries.indexOf('/usr/bin'))
  })

  it.skipIf(process.platform === 'win32')(
    'detects CLIs installed under pnpm 10, ~/.npm-global, ~/.npmrc prefix, nvm, fnm, and mise under a Dock PATH',
    async () => {
      const home = tempHome('harness-s085-detect-')
      const env: NodeJS.ProcessEnv = { HOME: home, PATH: DOCK_PATH }

      // 1. pnpm 10 layout (~/Library/pnpm on macOS, ~/.local/share/pnpm on Linux)
      const pnpmDir =
        process.platform === 'darwin'
          ? path.join(home, 'Library', 'pnpm')
          : path.join(home, '.local', 'share', 'pnpm')
      writeExecutable(pnpmDir, 's085-pnpm10-cli')

      // 2. ~/.npm-global/bin
      writeExecutable(path.join(home, '.npm-global', 'bin'), 's085-npm-global-cli')

      // 3. Custom prefix in ~/.npmrc (ignoring relative prefixes for safety)
      writeFileSync(
        path.join(home, '.npmrc'),
        ['# user npm config', 'prefix = "~/.custom-npm-prefix"', 'prefix = relative/bad'].join(
          '\n',
        ),
      )
      writeExecutable(path.join(home, '.custom-npm-prefix', 'bin'), 's085-npmrc-cli')

      // 4. nvm: alias/default -> lts/* -> lts/jod -> v22.14.0 beats newer v23.1.0, and other versions still work
      const nvmV22 = path.join(home, '.nvm', 'versions', 'node', 'v22.14.0', 'bin')
      const nvmV23 = path.join(home, '.nvm', 'versions', 'node', 'v23.1.0', 'bin')
      mkdirSync(path.join(home, '.nvm', 'alias', 'lts'), { recursive: true })
      writeFileSync(path.join(home, '.nvm', 'alias', 'default'), 'lts/*\n')
      writeFileSync(path.join(home, '.nvm', 'alias', 'lts', '*'), 'lts/jod\n')
      writeFileSync(path.join(home, '.nvm', 'alias', 'lts', 'jod'), 'v22.14.0\n')
      const nvmPreferred = writeExecutable(nvmV22, 's085-nvm-shared')
      writeExecutable(nvmV23, 's085-nvm-shared')
      writeExecutable(nvmV23, 's085-nvm-other')

      // 5. fnm: aliases/default/bin and node-versions/*/installation/bin
      const fnmRoot =
        process.platform === 'darwin'
          ? path.join(home, 'Library', 'Application Support', 'fnm')
          : path.join(home, '.local', 'share', 'fnm')
      writeExecutable(path.join(fnmRoot, 'aliases', 'default', 'bin'), 's085-fnm-default')
      writeExecutable(
        path.join(fnmRoot, 'node-versions', 'v22.5.0', 'installation', 'bin'),
        's085-fnm-versioned',
      )

      // 6. mise shims
      writeExecutable(path.join(home, '.local', 'share', 'mise', 'shims'), 's085-mise-cli')

      await expect(isInstalled('s085-pnpm10-cli', env)).resolves.toBe(true)
      await expect(isInstalled('s085-npm-global-cli', env)).resolves.toBe(true)
      await expect(isInstalled('s085-npmrc-cli', env)).resolves.toBe(true)
      await expect(locateCommand('s085-nvm-shared', env)).resolves.toBe(nvmPreferred)
      await expect(isInstalled('s085-nvm-other', env)).resolves.toBe(true)
      await expect(isInstalled('s085-fnm-default', env)).resolves.toBe(true)
      await expect(isInstalled('s085-fnm-versioned', env)).resolves.toBe(true)
      await expect(isInstalled('s085-mise-cli', env)).resolves.toBe(true)

      // Explicit command overrides still win over PATH lookups.
      const explicit = writeExecutable(path.join(home, 'explicit-bin'), 'custom-claude')
      overrides.push('s085-pnpm10-cli')
      setCommandOverride('s085-pnpm10-cli', explicit)
      await expect(locateCommand('s085-pnpm10-cli', env)).resolves.toBe(explicit)

      // Trusted lookup still rejects binaries inside an opened project folder.
      const project = tempHome('harness-s085-project-')
      const projectBin = path.join(project, 'bin')
      writeExecutable(projectBin, 's085-untrusted')
      await expect(
        locateCommand(
          's085-untrusted',
          { HOME: home, PATH: `${projectBin}:${DOCK_PATH}` },
          project,
        ),
      ).resolves.toBeUndefined()
    },
  )

  it.skipIf(process.platform !== 'darwin')(
    'gives agent CLIs a UTF-8 locale when launched from the macOS Dock without LANG/LC_*',
    async () => {
      const result = await runCli(
        process.execPath,
        ['-e', 'process.stdout.write(process.env.LANG || "")'],
        5_000,
        { env: { LANG: '', LC_ALL: '', LC_CTYPE: '' } },
      )
      expect(result.code).toBe(0)
      expect(result.stdout.trim()).toMatch(/\.UTF-8$/)

      // Explicit caller locale stays untouched.
      const explicit = await runCli(
        process.execPath,
        ['-e', 'process.stdout.write(process.env.LC_ALL || "")'],
        5_000,
        { env: { LANG: '', LC_ALL: 'C', LC_CTYPE: '' } },
      )
      expect(explicit.code).toBe(0)
      expect(explicit.stdout.trim()).toBe('C')
    },
  )

  it.skipIf(process.platform !== 'darwin')(
    'gives userAction git hooks a UTF-8 locale when launched without LANG/LC_*',
    async () => {
      const repo = tempHome('harness-s085-git-locale-')
      await runGit(['init'], { cwd: repo })
      await runGit(['config', 'user.email', 'test@example.com'], { cwd: repo })
      await runGit(['config', 'user.name', 'Test'], { cwd: repo })
      writeFileSync(path.join(repo, 'file.txt'), 'größe\n', 'utf8')
      await runGit(['add', 'file.txt'], { cwd: repo })

      const capturedFile = path.join(repo, 'hook-lang.txt')
      const hookFile = path.join(repo, '.git', 'hooks', 'pre-commit')
      writeFileSync(
        hookFile,
        `#!/bin/sh\nprintf '%s' "$LANG" > ${JSON.stringify(capturedFile)}\n`,
        {
          mode: 0o755,
        },
      )
      chmodSync(hookFile, 0o755)

      await runGit(['commit', '-m', 'test locale'], {
        cwd: repo,
        userAction: true,
        env: { LANG: undefined, LC_ALL: undefined, LC_CTYPE: undefined },
      })
      expect(readFileSync(capturedFile, 'utf8').trim()).toMatch(/\.UTF-8$/)
    },
  )
})
