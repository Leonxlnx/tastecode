import type { Session } from 'electron'
import { describe, expect, it } from 'vitest'
import { keepFilesOnThisComputer, onAnotherComputer } from './app-requests.js'

const PAGE = 'file:///C:/Apps/TasteCode/resources/ui/index.html'

describe('files the app page asks for', () => {
  it('are refused on another computer', () => {
    expect(onAnotherComputer('file://host.example/share/a.png', PAGE)).toBe(true)
    expect(onAnotherComputer('file:////host.example/share/a.png', PAGE)).toBe(true)
    expect(onAnotherComputer('file://127.0.0.1/share/a.png', PAGE)).toBe(true)
  })

  it('load from this computer', () => {
    expect(onAnotherComputer(PAGE, PAGE)).toBe(false)
    expect(onAnotherComputer('file:///C:/Apps/TasteCode/resources/ui/assets/a.js', PAGE)).toBe(
      false,
    )
    expect(onAnotherComputer('file:///Applications/TasteCode.app/ui/a.js', PAGE)).toBe(false)
    expect(onAnotherComputer('https://avatars.githubusercontent.com/u/1', PAGE)).toBe(false)
    expect(onAnotherComputer('not an address', PAGE)).toBe(false)
  })

  it('load from the share the app itself was started from, and no other', () => {
    const shared = 'file://nas/apps/TasteCode/ui/index.html'
    expect(onAnotherComputer('file://nas/apps/TasteCode/ui/assets/a.js', shared)).toBe(false)
    expect(onAnotherComputer('file://host.example/share/a.png', shared)).toBe(true)
  })

  it('are checked as each request starts', () => {
    type Listener = (details: { url: string }, callback: (answer: object) => void) => void
    let listener: Listener | undefined
    keepFilesOnThisComputer(
      {
        webRequest: {
          onBeforeRequest: (_filter: unknown, given: Listener) => (listener = given),
        },
      } as unknown as Pick<Session, 'webRequest'>,
      PAGE,
    )
    const answers: object[] = []
    listener!({ url: 'file://host.example/share/a.png' }, (answer) => answers.push(answer))
    listener!({ url: PAGE }, (answer) => answers.push(answer))
    expect(answers).toEqual([{ cancel: true }, { cancel: false }])
  })
})
