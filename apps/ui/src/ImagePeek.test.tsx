// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ImagePeek } from './ImagePeek'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement

beforeEach(async () => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.innerHTML = '<i data-peek="one.png"></i><i data-peek="two.png"></i>'
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<ImagePeek />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.useRealTimers()
})

const open = (at: number) =>
  act(async () => document.querySelectorAll<HTMLElement>('i[data-peek]')[at]!.click())
const seen = () => document.querySelector('.yl-view img')?.getAttribute('src')

describe('a picture opened large', () => {
  it('stays when it was opened while the one before was still closing', async () => {
    await open(0)
    expect(seen()).toBe('one.png')
    await act(async () => document.querySelector<HTMLElement>('.yl-view')!.click())
    await act(async () => void vi.advanceTimersByTime(60))
    await open(1)
    await act(async () => void vi.advanceTimersByTime(1_000))
    expect(seen()).toBe('two.png')
  })
})
