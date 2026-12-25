// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Avatar } from './Avatar'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const picture = () => document.querySelector('.yl-av > img')

it('keeps the letter until the picture has come, and for good when it fails', () => {
  render(<Avatar who="octo" src="http://127.0.0.1:1/octo.png" />)
  expect(document.querySelector('.yl-av__letter')?.textContent).toBe('O')
  expect(picture()?.hasAttribute('data-come')).toBe(false)
  fireEvent.load(picture()!)
  expect(picture()?.hasAttribute('data-come')).toBe(true)
  fireEvent.error(picture()!)
  expect(picture()).toBeNull()
})

it('has a picture that is at hand there at once', () => {
  vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true)
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(40)
  render(<Avatar who="octo" src="http://127.0.0.1:1/octo.png" />)
  expect(picture()?.hasAttribute('data-come')).toBe(true)
})
