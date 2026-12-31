// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  applyChatOrder,
  CHAT_ORDER_KEY,
  CLASSIC_CHAT_ORDER_KEY,
  loadChatOrder,
  moveId,
  moveIds,
  parseChatOrder,
  saveChatOrder,
  applyProjectOrder,
  CLASSIC_PROJECT_ORDER_KEY,
  loadProjectOrder,
  parseProjectOrder,
  PROJECT_ORDER_KEY,
  saveProjectOrder,
} from './order'

const chat = (id: string, created: number) => ({ id, created })

describe('applyChatOrder', () => {
  // Newest first, as the list sorts them.
  const chats = [chat('d', 4), chat('c', 3), chat('b', 2), chat('a', 1)]

  it('leaves a project you never ordered as it is', () => {
    expect(applyChatOrder(chats, undefined)).toBe(chats)
    expect(applyChatOrder(chats, [])).toBe(chats)
  })

  it('lists the chats in your order', () => {
    expect(applyChatOrder(chats, ['a', 'c', 'b', 'd']).map((one) => one.id)).toEqual([
      'a',
      'c',
      'b',
      'd',
    ])
  })

  it('slots a chat missing from the order in by date', () => {
    // You put the oldest on top; a newer chat started since goes above the first one in
    // the order it is not older than, so it lands on top too.
    const order = ['a', 'c', 'b']
    expect(applyChatOrder(chats, order).map((one) => one.id)).toEqual(['d', 'a', 'c', 'b'])
    // An older one (back from Pinned) goes below the newer saved ones.
    const back = [chat('c', 3), chat('x', 2.5), chat('b', 2)]
    expect(applyChatOrder(back, ['c', 'b']).map((one) => one.id)).toEqual(['c', 'x', 'b'])
  })

  it('forgets ids of chats that are gone', () => {
    expect(applyChatOrder(chats, ['gone', 'b', 'a', 'c', 'd']).map((one) => one.id)).toEqual([
      'b',
      'a',
      'c',
      'd',
    ])
    expect(applyChatOrder(chats, ['gone'])).toBe(chats)
  })
})

describe('moveIds', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']

  it('moves several together, in the order they had', () => {
    // `to` counts without the held one.
    expect(moveIds(ids, 'a', ['d'], 2)).toEqual(['b', 'c', 'a', 'd', 'e'])
    expect(moveIds(ids, 'd', ['a'], 4)).toEqual(['b', 'c', 'e', 'a', 'd'])
    expect(moveIds(ids, 'e', ['c'], 0)).toEqual(['c', 'e', 'a', 'b', 'd'])
  })

  it('lands before the next one that is not among them', () => {
    expect(moveIds(ids, 'a', ['b', 'c'], 0)).toEqual(ids)
    expect(moveIds(ids, 'b', ['c', 'd'], 2)).toEqual(['a', 'b', 'c', 'd', 'e'])
  })

  it('is moveId with none else', () => {
    for (const to of [0, 2, 4]) expect(moveIds(ids, 'c', [], to)).toEqual(moveId(ids, 'c', to))
  })
})

describe('moveId', () => {
  it('moves one id, counting places without it', () => {
    expect(moveId(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c'])
    expect(moveId(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
    expect(moveId(['a', 'b', 'c'], 'b', 9)).toEqual(['a', 'c', 'b'])
    expect(moveId(['a', 'b', 'c'], 'b', -2)).toEqual(['b', 'a', 'c'])
  })

  it('changes nothing for an id that is not there', () => {
    expect(moveId(['a', 'b'], 'z', 0)).toEqual(['a', 'b'])
  })
})

describe('the saved order', () => {
  it('reads only well-formed entries', () => {
    expect(parseChatOrder(null)).toBeNull()
    expect(parseChatOrder('not json')).toBeNull()
    expect(parseChatOrder('[1]')).toBeNull()
    expect(parseChatOrder('{"/a":["x","y"],"/b":[1],"/c":"x"}')).toEqual({ '/a': ['x', 'y'] })
  })

  it('takes 0.5.1’s order over until one is saved here, and leaves 0.5.1’s as it is', () => {
    localStorage.clear()
    const classic = JSON.stringify({ 'E:\\work\\app': ['t2', 't1'] })
    localStorage.setItem(CLASSIC_CHAT_ORDER_KEY, classic)
    expect(loadChatOrder()).toEqual({ 'E:\\work\\app': ['t2', 't1'] })

    saveChatOrder({ 'E:\\work\\app': ['t1', 't2'] })
    expect(loadChatOrder()).toEqual({ 'E:\\work\\app': ['t1', 't2'] })
    expect(localStorage.getItem(CHAT_ORDER_KEY)).toBe(
      JSON.stringify({ 'E:\\work\\app': ['t1', 't2'] }),
    )
    expect(localStorage.getItem(CLASSIC_CHAT_ORDER_KEY)).toBe(classic)
  })

  it('is empty when storage refuses', () => {
    const refusing = {
      getItem: () => {
        throw new Error('blocked')
      },
    } as unknown as Storage
    expect(loadChatOrder(refusing)).toEqual({})
  })
})

describe('the projects’ order', () => {
  const projects = ['a', 'b', 'c'].map((id) => ({ id }))

  it('lists them in your order, ones added since first, gone ones passed over', () => {
    expect(applyProjectOrder(projects, [])).toBe(projects)
    expect(applyProjectOrder(projects, ['c', 'a', 'b']).map((one) => one.id)).toEqual([
      'c',
      'a',
      'b',
    ])
    expect(applyProjectOrder(projects, ['gone', 'c', 'a']).map((one) => one.id)).toEqual([
      'b',
      'c',
      'a',
    ])
    expect(applyProjectOrder(projects, ['gone'])).toBe(projects)
  })

  it('reads 0.5.1’s order until one is saved here, and leaves it as it is', () => {
    localStorage.clear()
    expect(parseProjectOrder('{"a":1}')).toBeNull()
    expect(loadProjectOrder()).toEqual([])
    localStorage.setItem(CLASSIC_PROJECT_ORDER_KEY, '["D:\\\\b","D:\\\\a"]')
    expect(loadProjectOrder()).toEqual(['D:\\b', 'D:\\a'])
    saveProjectOrder(['D:\\a', 'D:\\b'])
    expect(loadProjectOrder()).toEqual(['D:\\a', 'D:\\b'])
    expect(localStorage.getItem(PROJECT_ORDER_KEY)).toBe('["D:\\\\a","D:\\\\b"]')
    expect(localStorage.getItem(CLASSIC_PROJECT_ORDER_KEY)).toBe('["D:\\\\b","D:\\\\a"]')
  })
})
