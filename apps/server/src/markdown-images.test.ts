import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { localImagePath, markdownImagePaths, showsImage } from './markdown-images.js'

const shot = path.join(os.tmpdir(), 'turn-rail-shot', 'rail-dark.png')
const spaced = path.join(os.tmpdir(), 'turn rail', 'rail light.png')

describe('markdownImagePaths', () => {
  it('finds the screenshots a reply shows by path', () => {
    const reply = `The rail now:\n![Rail, dark](${shot})\n![Rail, light](<${spaced}>)`
    expect(markdownImagePaths(reply)).toEqual([shot, spaced])
  })

  it('reads file URLs and percent-encoded paths as the files they name', () => {
    const url = pathToFileURL(spaced).href
    expect(markdownImagePaths(`![a](${url}) and ![b](${encodeURI(shot)} "title")`)).toEqual([
      spaced,
      shot,
    ])
  })

  it('leaves web addresses, links and relative paths alone', () => {
    const reply = [
      '![remote](https://example.com/a.png)',
      '![scheme-less](//example.com/a.png)',
      '![relative](shots/a.png)',
      `[a link, not an image](${shot})`,
    ].join('\n')
    expect(markdownImagePaths(reply)).toEqual([])
  })
})

describe('localImagePath', () => {
  it.each(['shots/äöü é (1).png', '..shots/a.png', 'net/a.png', '~a/b c.png'])(
    'reads %s below a folder of this computer',
    (name) => {
      const file = path.join(os.tmpdir(), name)
      expect(localImagePath(file)).toBe(file)
      expect(localImagePath(pathToFileURL(file).href)).toBe(file)
      expect(showsImage(`![a](<${file}>)`, file)).toBe(true)
    },
  )

  it.runIf(process.platform === 'win32').each([
    [
      'C:\\Users\\me\\OneDrive - Acme\\äöü\\a b.png',
      'C:\\Users\\me\\OneDrive - Acme\\äöü\\a b.png',
    ],
    ['C:/shots/../net/a.png', 'C:/shots/../net/a.png'],
    // A mapped drive is a drive of this computer.
    ['Z:\\shots\\a.png', 'Z:\\shots\\a.png'],
    ['file:///Z:/shots/a%20b.png', 'Z:\\shots\\a b.png'],
  ])('reads %s from its drive', (source, file) => {
    expect(localImagePath(source)).toBe(file)
    expect(showsImage(`![a](<${source}>)`, file)).toBe(true)
  })

  it('keeps a path whose name has a stray percent sign', () => {
    const odd = path.join(os.tmpdir(), '100%.png')
    expect(localImagePath(odd)).toBe(odd)
  })
})

/** Every spelling of a network or device path. */
const NETWORK_OR_DEVICE_PATHS = [
  '/\\host.example/share/a.png',
  '/%5Chost.example/share/a.png',
  '%5C%5Chost.example%5Cshare%5Ca.png',
  '\\\\host.example\\share\\a.png',
  '\\/host.example/share/a.png',
  '//host.example/share/a.png',
  '%2F%2Fhost.example/share/a.png',
  '\\\\?\\UNC\\host.example\\share\\a.png',
  'file://host.example/share/a.png',
  'file:////host.example/share/a.png',
  'file:///%5Chost.example/share/a.png',
  '/net/host.example/share/a.png',
  '/usr/../net/host.example/a.png',
  '/./net/host.example/a.png',
  '/usr/share/..%2F../net//host.example/a.png',
  'file:///usr/%2E%2E/net/host.example/a.png',
  '\\\\.\\C:\\shots\\a.png',
  '//?/C:/shots/a.png',
  '\\??\\C:\\shots\\a.png',
  '/%3F%3F/C:/shots/a.png',
]

describe('a network or device path', () => {
  it.each(NETWORK_OR_DEVICE_PATHS)('is never a picture to read: %s', (source) => {
    expect(localImagePath(source)).toBeUndefined()
    expect(markdownImagePaths(`![chart](${source})`)).toEqual([])
    expect(showsImage(`![chart](${source})`, source)).toBe(false)
  })
})

describe('showsImage', () => {
  it('matches the file however the reply spelled its path', () => {
    const reply = `![x](${pathToFileURL(shot).href})`
    expect(showsImage(reply, shot)).toBe(true)
    expect(
      showsImage(
        reply,
        path.join(os.tmpdir(), 'turn-rail-shot', '..', 'turn-rail-shot', 'rail-dark.png'),
      ),
    ).toBe(true)
    expect(showsImage(reply, spaced)).toBe(false)
  })
})
