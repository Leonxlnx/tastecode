import { describe, expect, it, vi } from 'vitest'

// The window's line to the host isn't wanted here: messages are handed in directly.
vi.mock('../../host', () => ({ host: { on: () => () => {} } }))
// A plain browser: no desktop app to say where a file is.
vi.stubGlobal('window', {})

const { fileOf, handedBack, NEW_SIDE_CHAT, onHandedBack, takeBack, takenAfterAll } =
  await import('./drafts')
const { pathOf } = await import('./paths')
const { isCreatify, setCreatify, withCreatify } = await import('../composer/creatify')

describe('a refused message handed back', () => {
  it('waits for its own chat’s box, and is taken once', () => {
    const heard = vi.fn()
    const stop = onHandedBack(heard)
    handedBack({ type: 'chat.draft', chat: 'c1', parts: [{ text: 'hello' }], why: 'No.' })
    expect(heard).toHaveBeenCalledTimes(1)
    expect(takeBack(null)).toBeUndefined()
    expect(takeBack('c2')).toBeUndefined()
    expect(takeBack('c1')).toMatchObject({ parts: [{ text: 'hello' }], why: 'No.' })
    expect(takeBack('c1')).toBeUndefined()
    stop()
  })

  // The marker came back as a file called Creatify, in the box beside the words.
  it('turns Creatify on again in its box, and shows no file for it', () => {
    setCreatify('c1', false)
    const parts = withCreatify([{ text: 'a poster' }])
    handedBack({ type: 'chat.draft', chat: 'c1', parts, why: 'No.' })
    expect(takeBack('c1')?.parts).toEqual([{ text: 'a poster' }])
    expect(isCreatify('c1')).toBe(true)
    expect(isCreatify(null)).toBe(false)
    handedBack({ type: 'chat.draft', chat: 'n1', parts, why: 'No.', gone: true })
    expect(takeBack(null)?.parts).toEqual([{ text: 'a poster' }])
    expect(isCreatify(null)).toBe(true)
    setCreatify(null, false)
  })

  it('goes to New chat’s box when its chat wasn’t started, one after another', () => {
    handedBack({ type: 'chat.draft', chat: 'n1', parts: [{ text: 'first' }], why: 'A', gone: true })
    handedBack({
      type: 'chat.draft',
      chat: 'n2',
      parts: [{ text: 'second' }],
      why: 'B',
      gone: true,
    })
    expect(takeBack('n1')).toBeUndefined()
    expect(takeBack(null)).toEqual({
      type: 'chat.draft',
      chat: 'n2',
      parts: [{ text: 'first' }, { text: '\n\n' }, { text: 'second' }],
      why: 'B',
      gone: true,
    })
  })

  it('keeps a side chat that wasn’t started out of New chat’s box', () => {
    handedBack({
      type: 'chat.draft',
      chat: 's1',
      parts: [{ text: 'aside' }],
      why: 'A',
      gone: true,
      kind: 'side',
    })
    expect(takeBack(null)).toBeUndefined()
    expect(takeBack('s1')).toBeUndefined()
    // It waits for the side chat's own box.
    expect(takeBack(NEW_SIDE_CHAT)?.parts).toEqual([{ text: 'aside' }])
  })

  it('keeps a chat’s message as its box’s draft at once, so a restart finds it there', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    })
    const { keptDraft, keepDraft } = await import('../drafts/kept')
    handedBack({ type: 'chat.draft', chat: 'f1', parts: [{ text: 'build it' }], why: 'No.' })
    // The window goes before the box took it: the kept draft is what the box gets next time.
    expect(keptDraft('f1')).toBe('build it')
    // After a draft kept already; not for a chat that wasn't started (New chat's box).
    keepDraft('f2', 'typed')
    handedBack({ type: 'chat.draft', chat: 'f2', parts: [{ text: 'refused' }], why: 'No.' })
    expect(keptDraft('f2')).toBe('typed\n\nrefused')
    handedBack({ type: 'chat.draft', chat: 'g1', parts: [{ text: 'gone' }], why: 'A', gone: true })
    expect(keptDraft(null)).toBe('')
    takeBack('f1')
    takeBack('f2')
    takeBack(null)
    vi.unstubAllGlobals()
    vi.stubGlobal('window', {})
  })

  it('lets go of one that was taken after all, also from the kept draft', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    })
    const { keptDraft, keepDraft } = await import('../drafts/kept')
    keepDraft('t1', 'typed')
    const back = (item: string, text: string) =>
      handedBack({ type: 'chat.draft', chat: 't1', parts: [{ text }], why: 'Lost.', item })
    back('m1', 'first')
    back('m2', 'second')
    expect(keptDraft('t1')).toBe('typed\n\nfirst\n\nsecond')
    takenAfterAll('t1', 'm1')
    expect(keptDraft('t1')).toBe('typed\n\nsecond')
    expect(takeBack('t1')?.parts).toEqual([{ text: 'second' }])
    vi.unstubAllGlobals()
    vi.stubGlobal('window', {})
  })

  it('keeps those sent before the app closed above the draft, in the order they were sent', async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    })
    const { keptDraft, keepDraft } = await import('../drafts/kept')
    keepDraft('e1', 'typed')
    const back = (item: string, text: string, earlier = true) =>
      handedBack({
        type: 'chat.draft',
        chat: 'e1',
        parts: [{ text }],
        why: 'Closed.',
        item,
        ...(earlier ? { earlier } : {}),
      })
    back('m1', 'first')
    back('m2', 'second')
    back('m3', 'refused', false)
    expect(keptDraft('e1')).toBe('first\n\nsecond\n\ntyped\n\nrefused')
    takenAfterAll('e1', 'm1')
    expect(keptDraft('e1')).toBe('second\n\ntyped\n\nrefused')
    takeBack('e1')
    vi.unstubAllGlobals()
    vi.stubGlobal('window', {})
  })

  it('ignores one with nothing in it', () => {
    handedBack({ type: 'chat.draft', chat: 'c3', parts: [], why: 'x' })
    expect(takeBack('c3')).toBeUndefined()
  })

  it('makes the attachments files again: an image’s bytes, a pasted text, a file by its path', async () => {
    const image = fileOf({ image: { name: 'shot.png', mime: 'image/png', data: btoa('PNG!') } })
    expect(image.name).toBe('shot.png')
    expect(image.type).toBe('image/png')
    expect(await image.text()).toBe('PNG!')
    // Its place on disk goes with it, for an agent that takes no pictures.
    const placed = fileOf({
      image: { name: 'b.png', mime: 'image/png', data: btoa('PNG!'), path: 'E:/shots/b.png' },
    })
    expect(pathOf(placed)).toBe('E:/shots/b.png')
    const pasted = fileOf({ file: { name: 'notes.txt', text: 'some notes' } })
    expect(await pasted.text()).toBe('some notes')
    expect(pathOf(pasted)).toBeUndefined()
    const onDisk = fileOf({ file: { name: 'a.ts', path: 'E:/work/app/a.ts' } })
    expect(onDisk.name).toBe('a.ts')
    // Sent again, it goes by its path as it did the first time.
    expect(pathOf(onDisk)).toBe('E:/work/app/a.ts')
  })
})
