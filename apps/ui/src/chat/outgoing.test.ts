// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { keepPath } from '../features/answers/paths'
import { attachmentOf } from '../message'
import { outgoing } from './outgoing'

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:preview')
})

const sent = async (file: File, path?: string) => {
  if (path) keepPath(file, path)
  const item = attachmentOf(file)
  // Its chip shows a picture either way.
  expect(item.kind).toBe('image')
  return outgoing([{ attachment: item.id }], new Map([[item.id, item]]))
}

describe('a picture as it is sent', () => {
  it('goes as a picture in the kinds every agent can look at', async () => {
    for (const type of ['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
      expect(await sent(new File(['AB'], 'shot', { type }), 'E:/work/shot')).toEqual([
        { image: { name: 'shot', mime: type, data: btoa('AB'), path: 'E:/work/shot' } },
      ])
  })

  // An SVG reached the agent as image.png: bytes no agent could open, its path lost.
  it('goes as the file it is in any other kind', async () => {
    for (const [name, type] of [
      ['logo.svg', 'image/svg+xml'],
      ['shot.avif', 'image/avif'],
      ['scan.tiff', 'image/tiff'],
      ['app.ico', 'image/x-icon'],
    ] as const)
      expect(await sent(new File(['x'], name, { type }), `E:/work/${name}`)).toEqual([
        { file: { name, path: `E:/work/${name}` } },
      ])
  })

  it('goes as its text when an SVG has no path', async () => {
    expect(await sent(new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }))).toEqual([
      { file: { name: 'logo.svg', text: '<svg/>' } },
    ])
  })

  it('keeps its bytes when there is no path and no text to send', async () => {
    expect(await sent(new File(['AB'], 'shot.avif', { type: 'image/avif' }))).toEqual([
      { image: { name: 'shot.avif', mime: 'image/avif', data: btoa('AB') } },
    ])
  })
})
