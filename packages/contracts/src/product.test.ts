import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as product from './product.js'
import * as root from './index.js'

describe('product entry', () => {
  it('is re-exported by the root entry as the same values', () => {
    expect(Object.keys(product).sort()).toEqual(['PRODUCT_NAME', 'PRODUCT_OS_NAME'])
    for (const [name, value] of Object.entries(product)) {
      expect(root[name as keyof typeof root]).toBe(value)
    }
  })

  it('stays light: it imports nothing, so no schema runs when the desktop shell reads it', () => {
    const source = readFileSync(new URL('./product.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/^\s*import\s/m)
  })

  it('holds two non-empty names without surrounding space', () => {
    for (const name of [product.PRODUCT_NAME, product.PRODUCT_OS_NAME]) {
      expect(name.length).toBeGreaterThan(0)
      expect(name).toBe(name.trim())
    }
  })
})
