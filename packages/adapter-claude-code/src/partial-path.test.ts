import { describe, expect, it } from 'vitest'
import { PATH_SCAN_LIMIT, PartialPath, pathSoFar } from './partial-path.js'

describe('the path of an edit whose input still streams', () => {
  it('is read once its closing quote has arrived', () => {
    expect(pathSoFar('{"file_path": "src/a')).toBeUndefined()
    expect(pathSoFar('{"file_path": "src/a.ts"')).toBe('src/a.ts')
    expect(pathSoFar('{"notebook_path":"n.ipynb", "new_source": "x')).toBe('n.ipynb')
  })

  it('reads escapes, and waits on a half-sent one', () => {
    expect(pathSoFar('{"file_path": "C:\\\\work\\\\a.ts"')).toBe('C:\\work\\a.ts')
    expect(pathSoFar('{"file_path": "C:\\')).toBeUndefined()
    expect(pathSoFar('{"file_path": "a\\"b"')).toBe('a"b')
  })

  it('answers once, then keeps nothing', () => {
    const path = new PartialPath()
    expect(path.add('{"file_path": "x')).toBeUndefined()
    expect(path.add('.ts", "content": "')).toBe('x.ts')
    expect(path.add('more')).toBeUndefined()
  })

  it('gives up past the scan limit', () => {
    const path = new PartialPath()
    expect(path.add(`{"content": "${'a'.repeat(PATH_SCAN_LIMIT)}`)).toBeUndefined()
    expect(path.add('", "file_path": "late.ts"')).toBeUndefined()
  })
})
