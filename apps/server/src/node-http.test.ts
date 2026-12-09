import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { createServer } from './node-http.js'

const here = path.dirname(fileURLToPath(import.meta.url))

describe('node:http at startup', () => {
  it('serves createServer without an ES import of node:http', async () => {
    const server = createServer((_request, response) => response.end('ok'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    try {
      await expect((await fetch(`http://127.0.0.1:${port}/`)).text()).resolves.toBe('ok')
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('is imported for its types only anywhere else in the server', () => {
    // A value import builds node:http's ES facade, which loads undici (see node-http.ts).
    // One statement only: nothing between `import` and `from` holds a quote.
    const valueImport = /^import\s+(?!type\s)[^'"]*?\sfrom\s+['"](?:node:)?http['"]/m
    const offenders = readdirSync(here, { recursive: true, encoding: 'utf8' }).filter(
      (name) =>
        name.endsWith('.ts') &&
        !name.endsWith('.test.ts') &&
        name !== 'node-http.ts' &&
        valueImport.test(readFileSync(path.join(here, name), 'utf8')),
    )
    expect(offenders).toEqual([])
  })
})
