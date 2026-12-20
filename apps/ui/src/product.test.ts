import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PRODUCT_NAME } from './product'

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), 'utf8')

describe("the interface's product name", () => {
  it("is product.json's", () => {
    expect(PRODUCT_NAME).toBe((JSON.parse(read('../../../product.json')) as { name: string }).name)
  })

  it('titles the page through the build, not as a literal in index.html', () => {
    expect(read('../index.html')).toContain('<title>__PRODUCT_NAME__</title>')
  })
})
