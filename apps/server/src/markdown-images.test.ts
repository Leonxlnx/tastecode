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
  it('keeps a path whose name has a stray percent sign', () => {
    const odd = path.join(os.tmpdir(), '100%.png')
    expect(localImagePath(odd)).toBe(odd)
  })
})

/** Every spelling of a file on another computer: looking one up contacts that host. */
const OTHER_COMPUTERS = [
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
]

describe('a picture on another computer', () => {
  it.each(OTHER_COMPUTERS)('is never a file to read: %s', (source) => {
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
