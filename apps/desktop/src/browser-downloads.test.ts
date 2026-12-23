import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { isBrowserDownloadMessage } from './browser-download-message.js'
import {
  BrowserDownloads,
  downloadFileName,
  freeDownloadPath,
  type DownloadItemLike,
} from './browser-downloads.js'

const DIR = path.join(path.sep, 'downloads')

function item(filename: string, total = 1000) {
  const listeners = new Map<string, (event: unknown, state: string) => void>()
  let received = 0
  const fake = {
    getFilename: () => filename,
    setSavePath: vi.fn(),
    getReceivedBytes: () => received,
    getTotalBytes: () => total,
    cancel: vi.fn(),
    on: vi.fn((event: string, listener: (event: unknown, state: string) => void) => {
      listeners.set(event, listener)
    }),
  }
  return {
    item: fake as unknown as DownloadItemLike & typeof fake,
    progress(bytes: number) {
      received = bytes
      listeners.get('updated')!({}, 'progressing')
    },
    done(state: 'completed' | 'cancelled' | 'interrupted') {
      listeners.get('done')!({}, state)
    },
  }
}

const embedder = () => ({ isDestroyed: () => false, send: vi.fn() })

describe('download file names', () => {
  it('keeps a plain name and makes a dangerous one safe', () => {
    expect(downloadFileName('report.pdf')).toBe('report.pdf')
    expect(downloadFileName('../../evil.exe')).toBe('evil.exe')
    expect(downloadFileName('C:\\Windows\\system.ini')).toBe('system.ini')
    expect(downloadFileName('a<b>c:d|e?f*.txt')).toBe('a_b_c_d_e_f_.txt')
    expect(downloadFileName('line\nbreak.txt')).toBe('line_break.txt')
    expect(downloadFileName('CON.txt')).toBe('_CON.txt')
    expect(downloadFileName('  .hidden. ')).toBe('hidden')
    expect(downloadFileName('')).toBe('download')
    const long = downloadFileName(`${'x'.repeat(400)}.zip`)
    expect(long.length).toBeLessThanOrEqual(180)
    expect(long.endsWith('.zip')).toBe(true)
  })

  it('finds a free name next to the ones taken', () => {
    const taken = new Set([path.join(DIR, 'a.zip'), path.join(DIR, 'a (1).zip')])
    expect(freeDownloadPath(DIR, 'a.zip', (one) => taken.has(one))).toBe(
      path.join(DIR, 'a (2).zip'),
    )
    expect(freeDownloadPath(DIR, 'b.zip', (one) => taken.has(one))).toBe(path.join(DIR, 'b.zip'))
    expect(freeDownloadPath(DIR, 'README', () => false)).toBe(path.join(DIR, 'README'))
  })
})

describe('downloads from Browser pages', () => {
  it('saves into the Downloads folder and tells the window how it goes', () => {
    let now = 0
    const downloads = new BrowserDownloads({
      directory: () => DIR,
      exists: () => false,
      now: () => now,
    })
    const one = item('report.pdf')
    const window = embedder()
    downloads.start(one.item, window)
    expect(one.item.setSavePath).toHaveBeenCalledWith(path.join(DIR, 'report.pdf'))
    const sent = () => window.send.mock.calls.map(([, message]) => message)
    expect(sent()).toEqual([
      expect.objectContaining({
        name: 'report.pdf',
        state: 'progressing',
        received: 0,
        total: 1000,
      }),
    ])
    expect(sent().every(isBrowserDownloadMessage)).toBe(true)

    // Progress is reported a few times a second at most.
    now = 100
    one.progress(200)
    now = 300
    one.progress(400)
    expect(sent().map((message) => message.received)).toEqual([0, 400])
    one.done('completed')
    expect(sent().at(-1)).toMatchObject({ state: 'completed', received: 400 })
  })

  it('never gives two running downloads the same name', () => {
    const downloads = new BrowserDownloads({ directory: () => DIR, exists: () => false })
    const first = item('same.zip')
    const second = item('same.zip')
    downloads.start(first.item, embedder())
    downloads.start(second.item, embedder())
    expect(second.item.setSavePath).toHaveBeenCalledWith(path.join(DIR, 'same (1).zip'))
    first.done('completed')
    const third = item('same.zip')
    downloads.start(third.item, embedder())
    expect(third.item.setSavePath).toHaveBeenCalledWith(path.join(DIR, 'same.zip'))
  })

  it('lets only the window it told cancel it or show it in its folder', () => {
    const files = new Set<string>()
    const downloads = new BrowserDownloads({
      directory: () => DIR,
      exists: (one) => files.has(one),
    })
    const one = item('a.txt')
    const window = embedder()
    downloads.start(one.item, window)
    const id = window.send.mock.calls[0]![1].id as string
    const show = vi.fn()

    expect(() => downloads.act(id, 'cancel', embedder(), show)).toThrow('Unknown download')
    expect(() => downloads.act('nope', 'cancel', window, show)).toThrow('Unknown download')
    expect(() => downloads.act(id, 'open', window, show)).toThrow('Invalid download action')

    downloads.act(id, 'show', window, show)
    expect(show).not.toHaveBeenCalled()
    downloads.act(id, 'cancel', window, show)
    expect(one.item.cancel).toHaveBeenCalledOnce()

    files.add(path.join(DIR, 'a.txt'))
    one.done('completed')
    downloads.act(id, 'show', window, show)
    expect(show).toHaveBeenCalledExactlyOnceWith(path.join(DIR, 'a.txt'))
    // Its end was missed: cancelling it says it again, as it was.
    const before = window.send.mock.calls.length
    downloads.act(id, 'cancel', window, show)
    expect(one.item.cancel).toHaveBeenCalledOnce()
    expect(window.send).toHaveBeenCalledTimes(before + 1)
    expect(window.send.mock.calls.at(-1)![1]).toMatchObject({ id, state: 'completed' })
  })

  it('still saves a download no window shows, and tells a closed window nothing', () => {
    const downloads = new BrowserDownloads({ directory: () => DIR, exists: () => false })
    const orphan = item('x.bin')
    downloads.start(orphan.item, undefined)
    expect(orphan.item.setSavePath).toHaveBeenCalledWith(path.join(DIR, 'x.bin'))

    const gone = { isDestroyed: () => true, send: vi.fn() }
    downloads.start(item('y.bin').item, gone)
    expect(gone.send).not.toHaveBeenCalled()
  })

  it('checks every message the window receives', () => {
    expect(
      isBrowserDownloadMessage({ id: 'a', name: 'b', state: 'completed', received: 1, total: 0 }),
    ).toBe(true)
    expect(
      isBrowserDownloadMessage({ id: 'a', name: 'b', state: 'opened', received: 1, total: 0 }),
    ).toBe(false)
    expect(
      isBrowserDownloadMessage({ id: 'a', name: '', state: 'completed', received: 1, total: 0 }),
    ).toBe(false)
    expect(
      isBrowserDownloadMessage({ id: 'a', name: 'b', state: 'completed', received: -1, total: 0 }),
    ).toBe(false)
    expect(isBrowserDownloadMessage(null)).toBe(false)
  })
})
