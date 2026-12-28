// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { forgetVisits, isRemembered, reloadVisits, titled, visited } from './history'

const kept = () =>
  (
    JSON.parse(localStorage.getItem('yolren.browser.history') ?? '[]') as {
      url: string
      title: string
      at: number
    }[]
  ).map(({ url, title, at }) => [url, title, at])

beforeEach(() => {
  localStorage.clear()
  reloadVisits()
})

describe('the pages opened in the Browser', () => {
  it('are kept newest first, with the title that comes after', () => {
    visited('https://a.example/', 1)
    titled('https://a.example/', 'A')
    visited('https://b.example/', 2)
    expect(kept()).toEqual([
      ['https://b.example/', '', 2],
      ['https://a.example/', 'A', 1],
    ])
  })

  it('count a page loaded again as one visit', () => {
    visited('https://a.example/', 1)
    titled('https://a.example/', 'A')
    visited('https://a.example/', 5)
    expect(kept()).toEqual([['https://a.example/', 'A', 5]])
  })

  it('leave out this computer’s own pages and what isn’t a page', () => {
    for (const url of ['http://127.0.0.1:5184/', 'http://localhost:3000/', 'about:blank', 'x'])
      expect(isRemembered(url), url).toBe(false)
    expect(isRemembered('https://github.com/')).toBe(true)
  })

  it('are gone when they are cleared', () => {
    visited('https://a.example/', 1)
    forgetVisits()
    expect(kept()).toEqual([])
  })
})
