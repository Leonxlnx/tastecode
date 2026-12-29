import { expect, it } from 'vitest'
import type { Project } from '../state/projects'
import { knownEntry, parseEntry, routeComputer } from './deep-links'

const projects = [{ path: 'C:\\My work', sessions: [{ id: 'chat-1' }] }] as Project[]

it('accepts only exact known destinations and treats the entire prompt as text', () => {
  const draft = parseEntry('tastecode://new?text=A%2BB+%26+%23%0A%2Fsend&project=C%3A%5CMy%20work')
  expect(draft).toEqual({ project: 'C:\\My work', text: 'A+B & #\n/send' })
  expect(knownEntry(draft!, projects)).toBe(true)
  expect(knownEntry({ project: 'C:\\My work\\..', text: '' }, projects)).toBe(false)
  expect(knownEntry(parseEntry('tastecode://chat/chat-1')!, projects)).toBe(true)
  expect(knownEntry({ id: 'missing' }, projects)).toBe(false)
})

it.each([
  'chat/',
  'chat/..',
  'chat/%2f',
  'chat/%00',
  'chat/a/b',
  'chat/a?send=true',
  'chat/a#b',
  'chat@evil/a',
  'chat/%FF',
  'chat/%',
  'new?text=abc',
  'new?project=',
  'new?project=a&project=b',
  'new?project=a&text=x&text=y',
  'new?project=a&send=true',
  'new?project=%0A',
  'new?project=a&text=%00',
  'new?project=a&text=%E2%80%AE',
  'pair?data=value',
])('rejects malformed or unsupported entry %s', (suffix) => {
  expect(parseEntry('tastecode://' + suffix)).toBeUndefined()
})

it('bounds the raw URL and each decoded field', () => {
  expect(parseEntry('tastecode://chat/' + 'a'.repeat(257))).toBeUndefined()
  expect(parseEntry('tastecode://new?project=' + 'a'.repeat(1025))).toBeUndefined()
  expect(parseEntry('tastecode://new?project=a&text=' + 'a'.repeat(4097))).toBeUndefined()
  expect(
    parseEntry('tastecode://new?project=a&text=' + '%F0%9F%94%94'.repeat(1500)),
  ).toBeUndefined()
})

it('switches only for a valid destination on a saved computer', () => {
  const key = 'B'.repeat(42) + 'A'
  const requested: string[] = []
  routeComputer((value) => {
    requested.push(value)
    return value === key
  })
  expect(parseEntry('tastecode://chat/..?computer=' + key)).toBeUndefined()
  expect(parseEntry('tastecode://new?project=x&computer=bad')).toBeUndefined()
  expect(requested).toEqual([])
  expect(parseEntry('tastecode://chat/id?computer=' + key)).toEqual({ id: 'id', computer: key })
  expect(parseEntry('tastecode://new?project=p&computer=' + key)).toEqual({
    project: 'p',
    text: '',
    computer: key,
  })
  expect(parseEntry('tastecode://chat/id?computer=' + 'C'.repeat(42) + 'A')).toBeUndefined()
})

it('does not open a pending chat on a different computer with the same chat id', () => {
  let active = 'A'
  routeComputer(
    () => false,
    () => active,
  )
  const entry = parseEntry('tastecode://chat/chat-1')!
  expect(knownEntry(entry, projects)).toBe(true)
  active = 'B'
  expect(knownEntry(entry, projects)).toBe(false)
})
