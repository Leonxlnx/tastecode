import { expect, it } from 'vitest'
import { directionOf } from './direction'

it('goes by the first letter that is no name, path or code', () => {
  expect(directionOf('שלום src/a.ts')).toBe('rtl')
  expect(directionOf('src/app/a.ts: שלום')).toBe('rtl')
  expect(directionOf('C:\\work\\a.ts ./b ~/c.md שלום')).toBe('rtl')
  expect(directionOf('`code` [](x.md) https://a.example/b שלום')).toBe('rtl')
  expect(directionOf('Done. שלום')).toBeUndefined()
  expect(directionOf('well-known שלום')).toBeUndefined()
  expect(directionOf('2026 … 12', 'rtl')).toBeUndefined()
  expect(directionOf('English', 'rtl')).toBe('ltr')
})

it('takes no longer for a long key or a row of dots among such words', () => {
  // A second and more for each piece of an answer that came, before.
  const began = performance.now()
  directionOf(`שלום ${'QUJD'.repeat(5000)}`)
  directionOf(`שלום ${'.'.repeat(5000)} ${'a/'.repeat(5000)}`)
  expect(performance.now() - began).toBeLessThan(200)
})
