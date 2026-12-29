import { expect, it } from 'vitest'
import { relative } from './paths'
it.each([
  ['C:\\repo\\src\\file', 'C:/repo', 'src\\file'],
  ['c:/Repo/src/file', 'C:\\repo\\', 'src/file'],
  ['C:/repos/file', 'C:\\repo', 'C:/repos/file'],
  ['/private/var/log', '/var', 'log'],
  ['/tmp/a', '/private/tmp/a', '.'],
  ['/Repo/file', '/repo', '/Repo/file'],
])('shows %s from %s', (file, root, expected) => expect(relative(file, root)).toBe(expected))
