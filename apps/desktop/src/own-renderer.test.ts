import { describe, expect, it } from 'vitest'
import {
  devServerUrl,
  isOwnRendererReload,
  isRendererFileUrl,
  rendererFileUrl,
} from './own-renderer.js'

describe('isOwnRendererReload', () => {
  const index = 'C:\\TasteCode\\resources\\ui\\index.html'
  const page = 'file:///C:/TasteCode/resources/ui/index.html'

  it('lets the page reload the renderer file it shows', () => {
    expect(isOwnRendererReload(page, page, index, true)).toBe(true)
    expect(isOwnRendererReload(`${page}#side-chat`, `${page}#side-chat`, index, true)).toBe(true)
  })

  it('blocks a navigation to anything but the page it shows', () => {
    expect(isOwnRendererReload(`${page}#side-chat`, page, index, true)).toBe(false)
    const other = 'file:///C:/TasteCode/resources/ui/other.html'
    expect(isOwnRendererReload(other, other, index, true)).toBe(false)
    expect(isOwnRendererReload('https://example.com/', 'https://example.com/', index, true)).toBe(
      false,
    )
    expect(isOwnRendererReload('not a url', 'not a url', index, true)).toBe(false)
  })
})

// Chromium reports the canonical form of whatever URL was loaded.
const loaded = (index: string, windows: boolean) => new URL(rendererFileUrl(index, windows)).href

describe('isRendererFileUrl', () => {
  it('matches the loaded renderer whatever case Windows started it with', () => {
    const index = 'c:\\Users\\me\\AppData\\Local\\Programs\\TasteCode\\resources\\web\\index.html'
    const url =
      'file:///C:/Users/me/AppData/Local/Programs/TasteCode/resources/web/index.html#/chat?x=1'
    expect(isRendererFileUrl(url, index, true)).toBe(true)
  })

  it('rejects other files and schemes', () => {
    const index = 'C:\\TasteCode\\resources\\web\\index.html'
    expect(isRendererFileUrl('file:///C:/TasteCode/resources/web/other.html', index, true)).toBe(
      false,
    )
    expect(isRendererFileUrl('file:///D:/TasteCode/resources/web/index.html', index, true)).toBe(
      false,
    )
    expect(isRendererFileUrl('https://example.com/index.html', index, true)).toBe(false)
  })

  it('stays exact on case-sensitive POSIX paths', () => {
    const index = '/Applications/TasteCode.app/Contents/Resources/web/index.html'
    expect(isRendererFileUrl(`file://${index}`, index, false)).toBe(true)
    expect(isRendererFileUrl(`file://${index.toLowerCase()}`, index, false)).toBe(false)
  })

  it('recognizes the URL it loads the renderer from', () => {
    const windows = 'C:\\Program Files\\TasteCode\\resources\\web\\index.html'
    const posix = '/Applications/TasteCode.app/Contents/Resources/web/index.html'
    expect(isRendererFileUrl(loaded(windows, true), windows, true)).toBe(true)
    expect(isRendererFileUrl(loaded(posix, false), posix, false)).toBe(true)
  })

  it('recognizes its renderer under an install path containing a percent sign', () => {
    for (const index of [
      'C:\\Users\\100%Dev\\AppData\\Local\\Programs\\TasteCode\\resources\\web\\index.html',
      'C:\\Users\\50% off\\TasteCode\\resources\\web\\index.html',
    ])
      expect(isRendererFileUrl(loaded(index, true), index, true)).toBe(true)
    for (const index of [
      '/Users/x/100%Dev/TasteCode.app/Contents/Resources/web/index.html',
      '/Users/x/50% off/TasteCode.app/Contents/Resources/web/index.html',
    ])
      expect(isRendererFileUrl(loaded(index, false), index, false)).toBe(true)
  })
})

describe('devServerUrl', () => {
  const env = { HARNESS_DEV_SERVER: 'http://127.0.0.1:5184' }

  it('uses the development server when the app runs from source', () => {
    expect(devServerUrl(env, false)).toBe('http://127.0.0.1:5184')
    expect(devServerUrl({}, false)).toBeUndefined()
  })

  it('ignores it in a packaged app', () => {
    expect(devServerUrl(env, true)).toBeUndefined()
  })
})
