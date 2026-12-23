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
    expect(of('server at http://localhost:3000/', 'curl -v http://localhost:3000')).toBeUndefined()
    expect(of('open http://localhost/ in a browser')).toBeUndefined()
    expect(of('all tests pass')).toBeUndefined()
  })
})
