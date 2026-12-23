// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ChatImage,
  ChatImageContext,
  MarkdownImage,
  MarkdownImageContext,
} from './MarkdownImage.js'

beforeEach(() => vi.stubGlobal('IntersectionObserver', undefined))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** Both pictures hand the address on as it was written. */
const asWritten = (source: string) => Promise.resolve(source)

function pictures(source: string) {
  return render(
    <>
      <ChatImageContext.Provider value={asWritten}>
        <ChatImage src={source} alt="In a reply" />
      </ChatImageContext.Provider>
      <MarkdownImageContext.Provider value={{ normalize: (value) => value, resolve: asWritten }}>
        <MarkdownImage src={source} alt="In a pull request" />
      </MarkdownImageContext.Provider>
    </>,
  )
}

describe('what a Markdown picture loads from', () => {
  it.each([
    'https://raw.githubusercontent.com/o/r/main/logo.png',
    'data:image/png;base64,iVBORw0KGgo=',
    'blob:null/2f7c3a52-5d1f-4c4e-9d3a-0b8e4c1d2a3f',
  ])('draws %s', async (source) => {
    pictures(source)
    await waitFor(() => expect(screen.getAllByRole('img')).toHaveLength(2))
    for (const picture of screen.getAllByRole('img')) {
      expect(picture.getAttribute('src')).toBe(source)
    }
  })

  it.each([
    '//host.example/share/a.png',
    '/\\host.example/share/a.png',
    '\\\\host.example\\share\\a.png',
    '/\t/host.example/share/a.png',
    ' //host.example/share/a.png',
    'file://host.example/share/a.png',
    'file:///C:/shots/a.png',
    'shots/a.png',
  ])('never lets the page look up a path: %s', async (source) => {
    const { container } = pictures(source)
    await waitFor(() => expect(screen.getAllByText(/Image unavailable/)).toHaveLength(2))
    expect(container.querySelector('img')).toBeNull()
  })
})
