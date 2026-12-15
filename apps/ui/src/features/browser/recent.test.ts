// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  forgetPage,
  forgetRecentPages,
  rememberPage,
  RECENT_KEPT,
  resetRecentForTests,
  useRecentPages,
} from './recent'

const list = () => JSON.parse(localStorage.getItem('yolren.browser.recent') ?? '[]') as string[]

beforeEach(() => {
  localStorage.clear()
  resetRecentForTests()
})

describe('the Browser’s recent addresses', () => {
  it('keeps web pages newest first, each once, at most RECENT_KEPT', () => {
    for (let i = 0; i < RECENT_KEPT + 3; i++) rememberPage(`http://127.0.0.1:4703/p${i}`)
    rememberPage('http://127.0.0.1:4703/p5/')
    const kept = list()
    expect(kept).toHaveLength(RECENT_KEPT)
    expect(kept[0]).toBe('http://127.0.0.1:4703/p5/')
    expect(kept.filter((u) => u.replace(/\/$/, '') === 'http://127.0.0.1:4703/p5')).toHaveLength(1)
  })

  it('never keeps what is not a web page', () => {
    for (const url of [
      'about:blank',
      'file:///C:/x',
      'chrome-error://chromewebdata/',
      'javascript:1',
    ])
      rememberPage(url)
    expect(list()).toEqual([])
  })

  it('forgets one address, and all of them with the Browser’s data', () => {
    rememberPage('https://a.test/')
    rememberPage('https://b.test/')
    forgetPage('https://a.test/')
    expect(list()).toEqual(['https://b.test/'])
    forgetRecentPages()
    expect(localStorage.getItem('yolren.browser.recent')).toBeNull()
  })

  it('reads a damaged entry as nothing', () => {
    localStorage.setItem('yolren.browser.recent', '{not json')
    resetRecentForTests()
    rememberPage('https://a.test/')
    expect(list()).toEqual(['https://a.test/'])
    expect(typeof useRecentPages).toBe('function')
  })
})
