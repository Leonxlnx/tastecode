import { describe, expect, it } from 'vitest'
import { scriptOf, shownCommand } from './command-words'

const WINDOWS = 'E:\\work\\my-app'
const MAC = '/Users/someone/work/my-app'

const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64')

describe('a command without the shell it is run through', () => {
  const PWSH = '"C:\\\\Program Files\\\\PowerShell\\\\7\\\\pwsh.exe"'
  const table: [name: string, command: string, shown: string][] = [
    // As Codex 0.166 writes it on Windows (adapter-codex fixtures/review-codex-0.166.jsonl).
    [
      'PowerShell by its quoted path',
      `${PWSH} -Command 'git status --short; git diff --; git diff --cached --'`,
      'git status --short; git diff --; git diff --cached --',
    ],
    // As its saved sessions read: the list of arguments joined to one text.
    [
      'PowerShell by its path with a space and no quotes',
      'C:\\Program Files\\PowerShell\\7\\pwsh.exe -Command git status --short; git diff --',
      'git status --short; git diff --',
    ],
    [
      'an own quote inside',
      `${PWSH} -Command 'node -e '"'"'console.log(1)'"'"''`,
      "node -e 'console.log(1)'",
    ],
    ['quotes inside quotes', `${PWSH} -Command "rg \\"two words\\" src"`, 'rg "two words" src'],
    ['doubled quotes', "pwsh -c 'Write-Output ''hi there'''", "Write-Output 'hi there'"],
    ['a backtick before a quote', 'pwsh -c "Write-Output `"hi there`""', 'Write-Output "hi there"'],
    [
      'the options in front',
      'powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "npm test"',
      'npm test',
    ],
    [
      'short options',
      'pwsh -nop -noni -ep Bypass -w Hidden -c npm test -- --run',
      'npm test -- --run',
    ],
    ['no option at all', "powershell 'npm test'", "'npm test'"],
    ['a script file', 'pwsh -NoProfile -File .\\tools\\check.ps1 -All', '.\\tools\\check.ps1 -All'],
    [
      'the call operator',
      '& "C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command "npm test"',
      'npm test',
    ],
    [
      'an encoded script',
      `powershell -NoProfile -EncodedCommand ${encoded('npm run "a b"')}`,
      'npm run "a b"',
    ],
    ['the short word for it', `pwsh -e ${encoded('npm test')}`, 'npm test'],
    [
      'cmd',
      'C:\\WINDOWS\\system32\\cmd.exe /c npm run start -- -p 4175',
      'npm run start -- -p 4175',
    ],
    [
      'cmd with its own quotes',
      'cmd /d /s /c "npm run build && echo "done""',
      'npm run build && echo "done"',
    ],
    ['cmd from Git Bash', 'cmd //c "npm test"', 'npm test'],
    ['cmd in quotes of another shell', "cmd.exe /c 'npm test'", 'npm test'],
    ['cmd that starts a quoted program', 'cmd /c "C:\\my tools\\x.exe" --all', 'x --all'],
    ['a word for it in front', 'Shell: npm test', 'npm test'],
    ['marks for code around it', 'Run command: `npm test`', 'npm test'],
    [
      'the folder it runs in after it',
      'npm test [current working directory C:\\work\\hello] (Runs the tests)',
      'npm test',
    ],
    ['a test of the shell at its end', 'test -f a [ -n "$b" ]', 'test -f a [ -n "$b" ]'],
    [
      'a program by its whole path',
      "& 'C:\\Program Files\\Git\\bin\\git.exe' status --short",
      'git status --short',
    ],
    [
      'a block that PowerShell is told',
      `${PWSH} -Command "& { cd src; git status }"`,
      'git status',
    ],
    ['a program by its path elsewhere', '/usr/local/bin/node a.mjs', 'node a.mjs'],
    ['bash', "bash -lc 'npm test'", 'npm test'],
    [
      'bash joined to one text',
      '/bin/bash -lc git status --short && ls',
      'git status --short && ls',
    ],
    ['zsh by its path', "/bin/zsh -lc 'rg --files | head'", 'rg --files | head'],
    ['sh with options', 'sh -e -o pipefail -c "make test"', 'make test'],
    ['env in front of a shell', "/usr/bin/env bash -c 'make test'", 'make test'],
    ['names given to the script', `bash -c 'echo "$1"' _ hello`, 'echo "$1"'],
    [
      'what the outer line does with it',
      "bash -lc 'npm test' 2>&1 | tail -5",
      'npm test 2>&1 | tail -5',
    ],
    ['a shell in a shell', `cmd /c powershell -Command "bash -lc 'npm test'"`, 'npm test'],
    [
      'a script typed into a shell',
      "bash <<'EOF'\nnpm test\nnpm run lint\nEOF",
      'npm test\nnpm run lint',
    ],
    [
      'a text cut in its middle',
      `${PWSH} -Command 'npm run build -- --wat`,
      'npm run build -- --wat',
    ],
    ['a shell that is all there is', 'bash', 'bash'],
    [
      'a script that a shell runs',
      'bash scripts/check.bash --all',
      'bash scripts/check.bash --all',
    ],
    ['a shell in another place', "docker exec web bash -lc 'ls'", "docker exec web bash -lc 'ls'"],
    ['no shell', 'git commit -m "bash -lc is gone"', 'git commit -m "bash -lc is gone"'],
    ['a shell that is typed into', 'pwsh -NoProfile -Command -', 'pwsh -NoProfile -Command -'],
    ['two blocks', '& { git status }; & { git log }', '& { git status }; & { git log }'],
    ['a block with one in it', '& { if ($a) { ls } }', 'if ($a) { ls }'],
  ]
  for (const [name, command, shown] of table)
    it(name, () => expect(shownCommand(command)).toBe(shown))

  it('leaves a script it cannot read as it came', () => {
    expect(shownCommand('pwsh -EncodedCommand !!!')).toBe('pwsh -EncodedCommand !!!')
    // As much of a cut one as there is.
    expect(shownCommand(`pwsh -enc ${encoded('npm run build').slice(0, 21)}`)).toMatch(/^npm run/)
  })

  it('gives all a shell is told to run where nothing may be left out of it', () => {
    expect(scriptOf(`bash -lc 'cd ${MAC} && CI=1 npm test'`)).toBe(`cd ${MAC} && CI=1 npm test`)
  })
})

describe('a line with room for what runs only', () => {
  it('leaves out the way to any folder, not a way that is all there is', () => {
    expect(shownCommand('cd "/srv/other site" && npm start', MAC)).toBe(
      'cd "/srv/other site" && npm start',
    )
    expect(shownCommand('cd "/srv/other site" && npm start', MAC, true)).toBe('npm start')
    expect(
      shownCommand("$env:CI = '1'; Set-Location 'C:\\work\\site'; node a.mjs", WINDOWS, true),
    ).toBe('node a.mjs')
    expect(shownCommand('cd /srv/other', MAC, true)).toBe('cd /srv/other')
  })
})

describe('the useful part of a command', () => {
  const table: [name: string, command: string, shown: string, cwd?: string][] = [
    ['the way into the project', `cd ${MAC} && npm test`, 'npm test'],
    ['into a folder of it', `cd ${MAC}/apps/ui && npm test`, 'npm test'],
    ['into one by its short name', 'cd apps/ui; npm test', 'npm test'],
    ['in quotes', `cd "${MAC}" && npm test`, 'npm test'],
    [
      'as PowerShell writes it',
      "Set-Location -LiteralPath 'E:\\work\\my-app'; npm test",
      'npm test',
      WINDOWS,
    ],
    ['on Windows in other letters', 'cd /d e:/Work/My-App && npm test', 'npm test', WINDOWS],
    ['as Git Bash names a disk', 'cd /e/work/my-app/apps && npm test', 'npm test', WINDOWS],
    ['that ends the script when it fails', 'cd apps/ui || exit 1\nnpm test', 'npm test'],
    ['but not out of it', 'cd ../other && npm test', 'cd ../other && npm test'],
    ['nor to somewhere else', 'cd /tmp && ls', 'cd /tmp && ls'],
    ['nor to a folder beside it', `cd ${MAC}-old && ls`, `cd ${MAC}-old && ls`],
    ['nor when going there is all', `cd ${MAC}`, 'cd .'],
    ['variables before a command', 'CI=1 NODE_ENV="test one" npm test', 'npm test'],
    ['set for the lines after it', 'export CI=1 && export A=b C=d\nnpm test', 'npm test'],
    ['through env', 'env -u HOME CI=1 npm test', 'npm test'],
    ['as PowerShell sets them', "$env:CI = '1'; $env:A='b'; npm test", 'npm test'],
    ['as cmd sets them', 'cmd /c "set CI=1&& npm test"', 'npm test'],
    ['a name for later', "$root = 'E:\\x y'; Get-ChildItem $root", 'Get-ChildItem $root'],
    [
      'but not work kept in a name',
      '$all = Get-ChildItem; $all.Count',
      '$all = Get-ChildItem; $all.Count',
    ],
    ['nor what is worked out', 'KEY=$(cat key.txt) npm test', 'KEY=$(cat key.txt) npm test'],
    ['variables that are all there is', 'export CI=1', 'export CI=1'],
    [
      'how PowerShell is set up',
      "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;\n$ErrorActionPreference = 'Stop'\nnpm test",
      'npm test',
    ],
    ['how bash is set up', 'set -euo pipefail\n# All of them.\nnpm test', 'npm test'],
    [
      'a text typed into a program',
      "node - <<'EOF'\nconsole.log(1)\nEOF",
      'node -\nconsole.log(1)\nEOF',
    ],
    ['a text handed to one', "@'\nconsole.log(1)\n'@ | node -", 'node -'],
    ['in brackets', '(cd apps/ui && npm test)', 'npm test'],
    ['two in brackets', '(cd a && ls) && (cd b && ls)', '(cd a && ls) && (cd b && ls)'],
    ['git told where it is', `git -C ${MAC} status`, 'git status'],
    ['the variables themselves', 'env | grep CI', 'env | grep CI'],
    [
      'a message written as a text of its own',
      `cd ${MAC} && git commit -m "$(cat <<'EOF'\nfix: say it once\nEOF\n)" && git push`,
      'git commit -m "fix: say it once" && git push',
    ],
  ]
  for (const [name, command, shown, cwd = MAC] of table)
    it(name, () => expect(shownCommand(command, cwd)).toBe(shown))

  it("names the project's files by their place in it", () => {
    expect(shownCommand(`cat ${MAC}/src/a.ts ${MAC}/b.ts`, MAC)).toBe('cat src/a.ts b.ts')
    expect(shownCommand(`rg x "${MAC}/src"`, MAC)).toBe('rg x src')
    expect(shownCommand(`rg x "${MAC}/my notes/a.md"`, MAC)).toBe('rg x "my notes/a.md"')
    expect(shownCommand(`ls ${MAC}`, MAC)).toBe('ls .')
    expect(shownCommand(`ls ${MAC}/`, MAC)).toBe('ls .')
    expect(shownCommand(`cat ${MAC}-old/a.ts`, MAC)).toBe(`cat ${MAC}-old/a.ts`)
    expect(shownCommand(`cat /backup${MAC}/a.ts`, MAC)).toBe(`cat /backup${MAC}/a.ts`)
    expect(
      shownCommand("Get-Content 'E:\\work\\my-app\\src\\a.ts'; type e:/work/my-app/b.ts", WINDOWS),
    ).toBe('Get-Content src\\a.ts; type b.ts')
    expect(shownCommand('cat /mnt/e/work/my-app/b.ts', WINDOWS)).toBe('cat b.ts')
    // However a name in it begins: a letter of any language, a pattern, a route's folder.
    expect(shownCommand('cat E:\\work\\my-app\\Über\\ä.ts', WINDOWS)).toBe('cat Über\\ä.ts')
    expect(shownCommand('ls E:\\work\\my-app\\*.ts', WINDOWS)).toBe('ls *.ts')
    expect(shownCommand(`cat ${MAC}/(app)/[id]/$name.tsx`, MAC)).toBe('cat (app)/[id]/$name.tsx')
    expect(shownCommand(`rg x "${MAC}/src/*.ts"`, MAC)).toBe('rg x "src/*.ts"')
    expect(shownCommand(`cat ${MAC}ä/a.ts`, MAC)).toBe(`cat ${MAC}ä/a.ts`)
    // Another folder than the last one asked about.
    expect(shownCommand(`cat ${MAC}/b.ts`, MAC)).toBe('cat b.ts')
  })

  it('leaves everything where the folder is not known, or is the whole disk', () => {
    expect(shownCommand(`cd ${MAC} && ls`)).toBe(`cd ${MAC} && ls`)
    expect(shownCommand('ls /usr', '/')).toBe('ls /usr')
    expect(shownCommand('ls C:\\x', 'C:\\')).toBe('ls C:\\x')
    expect(shownCommand('')).toBe('')
  })

  it('reads a command as long as a file at once', () => {
    const long = `bash -lc '${"echo it's fine; ".repeat(20_000)}`
    const from = performance.now()
    expect(shownCommand(long, MAC).startsWith('echo')).toBe(true)
    expect(shownCommand(`${'A=1 '.repeat(30_000)}`, MAC)).toBeTruthy()
    expect(shownCommand(`${"'".repeat(30_000)}`, MAC)).toBeTruthy()
    expect(shownCommand(`cd ${' '.repeat(30_000)}`, MAC)).toBeTruthy()
    expect(shownCommand(`ls ${'[in a] ('.repeat(40_000)}`, MAC)).toBeTruthy()
    expect(performance.now() - from).toBeLessThan(1500)
  })
})
