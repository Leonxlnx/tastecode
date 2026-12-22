import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ownedServerEnvironment } from './owned-server-env.js'

// The interface's index.html as its Vite build writes it: the server origins filled in.
const source = readFileSync(fileURLToPath(new URL('../../ui/index.html', import.meta.url)), 'utf8')
const built = source
  .replaceAll('__HARNESS_SERVER_ORIGIN__', 'ws://127.0.0.1:4311')
  .replaceAll('__HARNESS_SERVER_HTTP_ORIGIN__', 'http://127.0.0.1:4311')

function directives(html: string): Map<string, string[]> {
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1]
  expect(policy).toBeDefined()
  return new Map(
    policy!
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .filter((words) => words[0])
      .map(([name, ...sources]) => [name!, sources]),
  )
}

describe('the luneri interface Content-Security-Policy', () => {
  it('names the one local server the packaged shell starts its own server on', () => {
    const env = ownedServerEnvironment({}, built)
    expect(env['HARNESS_HOST']).toBe('127.0.0.1')
    expect(env['HARNESS_PORT']).toBe('4311')
    expect(env['HARNESS_RENDERER_ORIGIN']).toBe('file://')
  })

  it('allows no inline or evaluated script and no data: worker', () => {
    const csp = directives(built)
    expect(csp.get('script-src')).toEqual(["'self'"])
    expect(csp.get('worker-src')).toEqual(["'self'", 'blob:'])
    expect(csp.get('object-src')).toEqual(["'none'"])
    for (const sources of csp.values()) expect(sources).not.toContain("'unsafe-eval'")
  })

  it('loads remote images from GitHub avatars and loopback only', () => {
    const remote = directives(built)
      .get('img-src')!
      .filter((source) => /^https?:/.test(source))
    expect(remote).toEqual([
      'http://127.0.0.1:4311',
      'https://avatars.githubusercontent.com',
      'http://localhost:*',
      'http://127.0.0.1:*',
    ])
  })

  it('looks up no host for a link that was only drawn', () => {
    expect(source).toMatch(/http-equiv="x-dns-prefetch-control" content="off"/)
  })

  it('takes the title from the interface’s product name', () => {
    // Filled in by its build from apps/ui/src/product.ts (apps/ui/vite.config.ts).
    expect(/<title>([^<]*)<\/title>/.exec(source)?.[1]).toBe('__PRODUCT_NAME__')
    expect(source).not.toMatch(/yolren/i)
  })
})
