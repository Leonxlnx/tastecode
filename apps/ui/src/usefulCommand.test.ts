import { describe, expect, it } from 'vitest'
import { usefulCommand } from './usefulCommand'

describe('the useful part of a command', () => {
  it.each([
    // The shell's own path, with and without quotes, and its switches.
    [
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe -NoProfile -Command node takt.mjs --all',
      'node takt.mjs --all',
    ],
    ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command \'pnpm test\'', 'pnpm test'],
    ['powershell.exe -ExecutionPolicy Bypass -NoLogo -Command "pnpm build"', 'pnpm build'],
    ['/bin/zsh -lc "pnpm dev"', 'pnpm dev'],
    ["bash -lc 'cd apps/ui && pnpm vitest --watch host'", 'pnpm vitest --watch host'],
    ['cmd /d /s /c "npm start"', 'npm start'],
    // A shell in a shell.
    ['cmd.exe /c powershell -Command "npm run dev"', 'npm run dev'],
    // What only sets the scene.
    [
      "pwsh -Command \"$env:CI = '1'; Set-Location 'C:\\work'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; pnpm e2e\"",
      'pnpm e2e',
    ],
    ['set -e; export CI=1; cargo test', 'cargo test'],
    // Nothing else is in it: it stays.
    ['cd apps/ui', 'cd apps/ui'],
    ['bash scripts/run -v', 'bash scripts/run -v'],
    ['python -m http.server 8765', 'python -m http.server 8765'],
    ['npm run dev rm -rf ./build', 'npm run dev rm -rf ./build'],
    ['Start the dev server', 'Start the dev server'],
    ['', ''],
  ])('%s', (command, words) => {
    expect(usefulCommand(command)).toBe(words)
  })

  it('names long paths of a long command by their ends', () => {
    expect(
      usefulCommand(
        'pwsh -Command node C:\\Users\\someone\\projects\\site\\scripts\\check.mjs --browser chromium --size 1440',
      ),
    ).toBe('node C:\\Users\\…\\check.mjs --browser chromium --size 1440')
  })

  it('takes no time over a command made to be hard to read', () => {
    const start = performance.now()
    usefulCommand(`bash ${'-a b '.repeat(4000)}`)
    usefulCommand(`C:\\${'a b\\'.repeat(4000)}`)
    usefulCommand(`cd ${'a '.repeat(8000)}`)
    expect(performance.now() - start).toBeLessThan(400)
  })
})
