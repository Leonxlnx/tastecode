// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FOLD_CLOSE_MS, FoldedRows } from './FoldedRows'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
beforeEach(() => {
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

const rows = (n: number) => () => Array.from({ length: n }, (_, i) => <p key={i}>row {i}</p>)
const draw = (open: boolean, make = rows(500)) =>
  act(async () => root.render(<FoldedRows open={open}>{make}</FoldedRows>))

describe('a fold’s rows', () => {
  it('are not drawn, nor even made, while the fold is closed', async () => {
    const make = vi.fn(rows(500))
    await draw(false, make)
    expect(host.querySelectorAll('p')).toHaveLength(0)
    expect(make).not.toHaveBeenCalled()
  })

  it('are drawn in the same commit that opens the fold', async () => {
    await draw(false)
    await draw(true)
    expect(host.querySelectorAll('p')).toHaveLength(500)
  })

  it('stay while the fold slides shut, then leave', async () => {
    await draw(true)
    await draw(false)
    expect(host.querySelectorAll('p')).toHaveLength(500)
    await act(async () => vi.advanceTimersByTime(FOLD_CLOSE_MS - 1))
    expect(host.querySelectorAll('p')).toHaveLength(500)
    await act(async () => vi.advanceTimersByTime(1))
    expect(host.querySelectorAll('p')).toHaveLength(0)
  })

  it('stay when the fold opens again before it has shut', async () => {
    await draw(true)
    await draw(false)
    await draw(true)
    await act(async () => vi.advanceTimersByTime(FOLD_CLOSE_MS * 2))
    expect(host.querySelectorAll('p')).toHaveLength(500)
  })
})
