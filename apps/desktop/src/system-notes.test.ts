import { describe, expect, it, vi } from 'vitest'
import type { LuneriNote } from './luneri-ipc.js'
import {
  noteId,
  SystemNotes,
  tagOfId,
  tagOfLaunch,
  takesUrgent,
  toastXml,
  type NoteOptions,
} from './system-notes.js'
import { ToastHold } from './toast-hold.js'

type Heard = (...args: unknown[]) => void

function desk(platform: NodeJS.Platform = 'win32', urgent = true) {
  /** What the system has up or in its list, by the name it knows it by, as Windows keeps it. */
  const list = new Map<string, NoteOptions>()
  const made: { options: NoteOptions; say: (event: string, ...args: unknown[]) => void }[] = []
  const open = vi.fn<(tag: string) => void>()
  const hold = new ToastHold()
  const notes = new SystemNotes({
    platform,
    urgent,
    hold: (show) => hold.show(show),
    open,
    create: (options) => {
      const heard = new Map<string, Heard>()
      made.push({ options, say: (event, ...args) => heard.get(event)?.(...args) })
      return {
        on: (event: string, listener: unknown) => heard.set(event, listener as Heard),
        show: () => {
          list.set(options.id, options)
          heard.get('show')?.()
        },
        close: () => void list.delete(options.id),
      }
    },
  })
  const note = (tag: string, body = 'Finished', more: Partial<LuneriNote> = {}) =>
    notes.post({ title: `Chat ${tag}`, body, tag, ...more })
  return {
    list,
    made,
    open,
    hold,
    notes,
    note,
    bodies: () => [...list.values()].map((o) => o.body),
  }
}

describe('a notification that matters', () => {
  it('is urgent for a Windows that knows those, and an ordinary one for any other system', () => {
    const now = desk()
    now.note('a', 'Needs you', { urgent: true })
    now.note('b')
    const [asks, done] = now.made.map(({ options }) => options.toastXml ?? '')
    expect(asks).toMatch(/^<toast scenario="urgent" launch="type=click&amp;tag=/)
    expect(done).not.toContain('scenario')
    const older = desk('win32', false)
    older.note('a', 'Needs you', { urgent: true })
    expect(older.made[0]!.options.toastXml).not.toContain('scenario')
    const mac = desk('darwin')
    mac.note('a', 'Needs you', { urgent: true })
    expect(mac.made[0]!.options.toastXml).toBeUndefined()
  })

  it('is known since Windows 11 22H2', () => {
    expect(takesUrgent('win32', '10.0.22631')).toBe(true)
    expect(takesUrgent('win32', '10.0.22000')).toBe(false)
    expect(takesUrgent('win32', '10.0.19045')).toBe(false)
    expect(takesUrgent('win32', '')).toBe(false)
    expect(takesUrgent('darwin', '25.0.99999')).toBe(false)
  })

  it('waits as any other while an agent uses the computer', () => {
    const { note, hold, bodies } = desk()
    hold.setHeld(true)
    expect(hold.held).toBe(true)
    note('a', 'Needs you', { urgent: true })
    expect(bodies()).toEqual([])
    hold.setHeld(false)
    expect(bodies()).toEqual(['Needs you'])
  })
})

describe('a chat’s notification in the system', () => {
  it('takes the place of the one before, which cannot take it away again', () => {
    const { note, bodies, notes } = desk()
    note('a', 'Needs you: Which colour?')
    note('b')
    note('a', 'The login works again.')
    expect(bodies()).toEqual(['Finished', 'The login works again.'])
    expect(notes.size).toBe(2)
  })

  it('goes once the chat was seen, and leaves the others', () => {
    const { note, list, notes } = desk()
    note('a')
    note('b')
    notes.seen(['a', 'never heard of'])
    expect([...list.values()].map((one) => one.title)).toEqual(['Chat b'])
  })

  it('stays the app’s when its banner had its time: it lies in the list and can be pressed', () => {
    const { note, made, notes, list, open } = desk()
    note('a')
    made[0]!.say('close', { reason: 'timedOut' })
    expect(notes.size).toBe(1)
    made[0]!.say('click')
    expect(open).toHaveBeenCalledExactlyOnceWith('a')
    expect(list.size).toBe(0)
    expect(notes.size).toBe(0)
  })

  it('goes from the list also after its banner had its time', () => {
    const { note, made, notes, list } = desk()
    note('a')
    made[0]!.say('close', { reason: 'timedOut' })
    notes.seen(['a'])
    expect(list.size).toBe(0)
  })

  it('is let go of when the person dismissed it, and an old one’s end leaves the newer', () => {
    const { note, made, notes } = desk()
    note('a')
    note('a', 'Again')
    made[0]!.say('close', { reason: 'applicationHidden' })
    expect(notes.size).toBe(1)
    made[1]!.say('close', { reason: 'userCanceled' })
    expect(notes.size).toBe(0)
  })

  it('says what came of it', () => {
    const { notes, made } = desk()
    const heard = { shown: vi.fn(), failed: vi.fn() }
    notes.post({ title: 'Syntax', body: 'Hello', tag: '' }, heard)
    expect(heard.shown).toHaveBeenCalledOnce()
    made[0]!.say('failed', {}, 'Settings prevent the notification from being delivered.')
    expect(heard.failed).toHaveBeenCalledWith(expect.stringContaining('Settings prevent'))
    expect(notes.size).toBe(0)
  })

  it('waits while an agent uses the computer, and never comes up when it was seen meanwhile', () => {
    const { note, hold, notes, list } = desk()
    hold.setHeld(true)
    note('a')
    note('b')
    notes.seen(['a'])
    expect(list.size).toBe(0)
    hold.setHeld(false)
    expect([...list.values()].map((one) => one.title)).toEqual(['Chat b'])
  })

  it('does not pile up without end', () => {
    const { note, notes } = desk()
    for (let i = 0; i < 150; i += 1) note(`chat-${i}`)
    expect(notes.size).toBe(100)
  })
})

describe('what the system knows it by', () => {
  it('is the same for the same chat, short enough for Windows, and names the chat on macOS', () => {
    const long = 'c'.repeat(256)
    expect(noteId(long, 'win32')).toBe(noteId(long, 'win32'))
    expect(noteId(long, 'win32')).toMatch(/^[0-9a-f]{40}$/)
    expect(noteId('a', 'win32')).not.toBe(noteId('b', 'win32'))
    expect(tagOfId(noteId('a:b/c', 'darwin'))).toBe('a:b/c')
    expect(tagOfId('6F0E7C52-41B8-4C0C-9E33-8D0B6B7A51F4')).toBeUndefined()
  })

  it('carries the chat through a restart on Windows', () => {
    const note = { title: 'A & B', body: 'x', tag: 'fed & "odd"=1' }
    const xml = toastXml(note, noteId(note.tag, 'win32'))
    const launch = /launch="([^"]*)"/.exec(xml)![1]!.replaceAll('&amp;', '&')
    expect(tagOfLaunch(launch)).toBe(note.tag)
    // One without a chat (a try), one from before this, and one that isn't ours.
    expect(tagOfLaunch('type=click&tag=1&chat=')).toBe('')
    expect(tagOfLaunch('')).toBeUndefined()
    expect(tagOfLaunch('chat=%E0%A4%A')).toBeUndefined()
  })

  it('is XML whatever a chat is called and says', () => {
    const said = toastXml(
      { title: '<b> "Fix" & \u0007go', body: 'Half \ud83d and whole 🌱', tag: 'a', silent: true },
      'id',
    )
    expect(said).toContain('<text>&lt;b&gt; &quot;Fix&quot; &amp; go</text>')
    expect(said).toContain('<text>Half  and whole 🌱</text>')
    expect(said).toContain('<audio silent="true"/>')
    expect(toastXml({ title: 'Syntax', body: 'x', tag: '' }, 'id')).not.toContain('<audio')
    // Empty words would show as a blank card with no line at all.
    expect(toastXml({ title: '', body: '', tag: '' }, 'id')).toContain('<text> </text>')
  })
})
