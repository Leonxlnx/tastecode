import { describe, expect, it } from 'vitest'
import { gistOf } from './step-gist'

const said = (command: string) => {
  const { does, object } = gistOf(command)
  return `${does}: ${object}`
}

describe('what a command does', () => {
  it('is reading, where it only prints files', () => {
    expect(said("Get-Content -Raw 'apps/ui/src/panel/Tasks.tsx'")).toBe('read: Tasks.tsx')
    expect(said('Get-Content -Path src/a.ts -TotalCount 80')).toBe('read: a.ts')
    expect(said("sed -n '1,120p' packages/proc/src/index.ts")).toBe('read: index.ts')
    expect(said('cat a.ts b.ts | head -40')).toBe('read: a.ts, b.ts')
    expect(said('head -n 20 a.ts; tail -5 b.ts')).toBe('read: a.ts, b.ts')
    expect(gistOf('cat src/a.ts b.ts').files).toEqual(['src/a.ts', 'b.ts'])
    expect(said('cat a b c d e')).toBe('read: 5 files')
    expect(said('cat "my notes.md" 2>/dev/null')).toBe('read: my notes.md')
    expect(said("sed -n '1,60p' src/a.ts && sed -n '60,140p' src/a.ts && cat b.ts")).toBe(
      'read: a.ts, b.ts',
    )
  })

  it('is searching, by what it looks for and where', () => {
    expect(said("rg -n 'heardTasks|useTasks' apps/ui/src")).toBe(
      'search: heardTasks|useTasks in src',
    )
    expect(said('grep -rn "signIn" . | head -20')).toBe('search: signIn')
    expect(said('rg -n -g "*.ts" signIn src tests')).toBe('search: signIn in src and tests')
    expect(said('git grep -n TODO')).toBe('search: TODO')
    expect(said("Select-String -Path src/*.ts -Pattern 'signIn'")).toBe('search: signIn in *.ts')
    expect(said('rg -n a src && rg -n b src')).toBe('search: a in src, b in src')
  })

  it('is listing, where it only names files', () => {
    expect(
      said(
        "Get-ChildItem -Recurse -Filter '*.test.tsx' apps/ui/src/panel | Select-Object -ExpandProperty FullName",
      ),
    ).toBe('list: *.test.tsx in panel')
    expect(said('ls -la')).toBe('list: ')
    expect(said('ls src/chat')).toBe('list: in chat')
    expect(said('rg --files src')).toBe('list: in src')
    expect(said("find . -name '*.png' -maxdepth 2")).toBe('list: *.png')
    expect(
      said(
        "Get-ChildItem -Recurse -Filter *.ts src | Where-Object { $_.FullName -notmatch 'dist|out' } | ForEach-Object { $_.Name }",
      ),
    ).toBe('list: *.ts in src')
    expect(said("rg --files src | sed -n '1,40p'")).toBe('list: in src')
  })

  it('names what is done with the output, and leaves out what only picks from it', () => {
    expect(said('cat fix.patch | git apply --3way')).toBe('run: cat fix.patch | git apply')
    expect(said('Get-ChildItem *.log | Sort-Object Length | Remove-Item -Force')).toBe(
      'run: Get-ChildItem *.log | Remove-Item',
    )
    expect(said('rg -l old src | xargs sed -i s/old/new/')).toBe('run: rg -l old src | xargs sed')
    expect(said('pnpm build 2>&1 | tee build.log')).toBe('run: pnpm build')
    expect(said('curl -s https://example.com/a.json | jq -r .tag')).toBe(
      'run: curl -s https://example.com/a.json',
    )
    expect(said('cat a.sql | psql && git status')).toBe('run: cat a.sql | psql, git status')
    // Not understood: up to its first pipe, with a sign that more follows.
    expect(
      said("Get-Content $p | ForEach-Object { if ($i -ge 200) { '{0}: {1}' -f $i, $_ }; $i++ }"),
    ).toBe('run: Get-Content $p …')
    expect(said('for f in $(git diff | head); do echo "$f"; done')).toBe(
      'run: for f in $(git diff | head); do echo "$f"; done',
    )
  })

  it('is running a command by its first useful words, without what its output goes through', () => {
    expect(said('pnpm vitest run src/tasks.test.tsx --reporter=dot')).toBe(
      'run: pnpm vitest run src/tasks.test.tsx --reporter=dot',
    )
    expect(said('pnpm test 2>&1 | tail -30')).toBe('run: pnpm test')
    expect(said('pnpm test > /dev/null 2>&1; echo $?')).toBe('run: pnpm test')
    expect(said('cd web && pnpm build')).toBe('run: pnpm build')
    expect(said('git status --short; git diff --stat')).toBe('run: git status, git diff')
    expect(said("git add -A; git commit -m 'fix: newest task first'")).toBe(
      'run: git add, git commit',
    )
    expect(said('mkdir -p out && cp -r a out && pnpm build && node x.mjs')).toBe(
      'run: mkdir out, cp a, pnpm build and more',
    )
  })

  it('does not take the code of a script for its name', () => {
    expect(said("node -e \"const a = require('fs'); a.rmSync('x')\"")).toBe('run: node script')
    expect(said('python3 -c "import json; print(1)" | head')).toBe('run: python3 script')
    expect(said('python -')).toBe('run: python script')
    expect(said('node scripts/shoot.mjs -e x')).toBe('run: node scripts/shoot.mjs -e x')
    expect(said('perl -v')).toBe('run: perl -v')
  })

  it('never calls something a look that does more', () => {
    for (const command of [
      'cat a.ts > b.ts',
      'cat list.txt | xargs rm',
      "find . -name '*.tmp' -delete",
      "find . -name '*.tmp' -exec rm {} ;",
      "find . -name '*.log' -fprint found.txt",
      "fd '.tmp$' -x rm",
      'fd -e log -X rm',
      'fd -e log --exec-batch rm',
      "sed -i 's/a/b/' a.ts",
      'cat a.ts && rm a.ts',
      'rg -l old | xargs sed -i s/old/new/',
      'Get-ChildItem *.log | ForEach-Object { Remove-Item $_ }',
      'ls $(rm x)',
      "Get-ChildItem -Recurse -Filter '*.log' $env:TEMP | Remove-Item -Force",
      'Get-ChildItem *.log | Where-Object { Remove-Item $_ }',
      'cat fix.patch | git apply --3way',
      'cat deploy.txt | bash',
      'cat names.txt | sort -o names.txt',
      'echo key=1 > .env; cat .env',
      'echo y | npx create-thing; ls',
      'cat a.ts …',
    ])
      expect(gistOf(command).does, command).toBe('run')
  })

  it('takes any text without a word of its own for it', () => {
    for (const command of ['', '   ', '|', '&&', '"', "it's", '(', 'a'.repeat(5000)])
      expect(gistOf(command).does).toBe('run')
    expect(gistOf('x '.repeat(400)).object.length).toBeLessThanOrEqual(73)
  })
})
