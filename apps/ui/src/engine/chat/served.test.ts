import { describe, expect, it } from 'vitest'
import { servedPage } from './served'

const of = (output: string, command = 'pnpm dev') => servedPage(command, output)

describe('the page a command serves', () => {
  it('is the address a dev server prints as it starts', () => {
    expect(of('  VITE v7  ready in 312 ms\n\n  ➜  Local:   http://localhost:5173/\n')).toBe(
      'http://localhost:5173/',
    )
    expect(
      of(
        '\u001b[32m➜\u001b[39m  Local:   \u001b[36mhttp://localhost:\u001b[1m5174\u001b[22m/\u001b[39m',
      ),
    ).toBe('http://localhost:5174/')
    expect(of('* Running on http://127.0.0.1:5000. Press CTRL+C to quit')).toBe(
      'http://127.0.0.1:5000/',
    )
    expect(of('Serving HTTP on 0.0.0.0 port 8000 (http://0.0.0.0:8000/) ...')).toBe(
      'http://localhost:8000/',
    )
    expect(of('built\nhttp://app.localhost\n')).toBe('http://app.localhost/')
  })

  it('is the server that spoke last, by the address it gave first', () => {
    expect(
      of(
        'Server ready at http://localhost:4000/app\nLocal: http://localhost:3000/\nInspect: http://localhost:3000/__inspect/ (open)\n',
      ),
    ).toBe('http://localhost:3000/')
  })

  it('is found behind the start of a long output, and after a restart at its end', () => {
    const noise = 'GET /assets/index.js 200\n'.repeat(4_000)
    expect(of(`Local: http://localhost:3000/\n${noise}`)).toBe('http://localhost:3000/')
    expect(of(`Local: http://localhost:3000/\n${noise}Local: http://localhost:3001/`)).toBe(
      'http://localhost:3001/',
    )
  })

  it('is none for another computer, an error, a request or a bare localhost', () => {
    expect(of('Docs: open https://vite.dev/guide')).toBeUndefined()
    expect(of('Network: http://192.168.0.4:5173/ running')).toBeUndefined()
    expect(of('Error: server refused http://localhost:3000/')).toBeUndefined()
    expect(of('fetching http://localhost:3000/api/users')).toBeUndefined()
    expect(of('open http://localhost/ in a browser')).toBeUndefined()
    expect(of('all tests pass')).toBeUndefined()
  })

  const README = 'Open [http://localhost:3000](http://localhost:3000) with your browser.'

  it.each([
    'cat README.md',
    "sed -n '1,80p' playwright.config.ts",
    'cd site && cat README.md | head -40',
    'rg -n "localhost|127.0.0.1" .',
    "grep -rn 'http://\\|https://' src; echo done",
    'git diff HEAD~1 2>&1',
    'git show HEAD:README.md',
    'type docs\\README.md',
    'Get-Content .\\README.md -TotalCount 40',
    `bash -lc 'cat README.md'`,
    `/bin/zsh -lc "cd site && sed -n 1,80p README.md"`,
    `bash -lc 'rg '"'"'open|visit'"'"' README.md'`,
    '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -NoProfile -Command "Get-Content README.md"',
    'cmd.exe /d /s /c "type README.md"',
    'LC_ALL=C sudo cat README.md',
    '(cat README.md)',
    'curl -v http://localhost:3000',
    'sleep 2 && curl -s http://localhost:3000',
    '/usr/bin/curl.exe http://localhost:3000',
  ])('is none for %s, which serves nothing', (command) => {
    expect(of(README, command)).toBeUndefined()
  })

  it.each([
    'npm run dev > dev.log 2>&1 & sleep 3; cat dev.log',
    'cd site && PORT=3000 pnpm dev | head -20',
    `bash -lc 'cat .env && npm start'`,
    '& "C:\\tools\\node.exe" server.js',
    'python -m http.server 3000',
    'npx http-server -p 3000',
    './serve.sh',
    'bash dev.sh',
  ])('is found for %s', (command) => {
    expect(of(README, command)).toBe('http://localhost:3000/')
  })

  it('is found for a command nobody named', () => {
    expect(servedPage(undefined, README)).toBe('http://localhost:3000/')
  })
})
