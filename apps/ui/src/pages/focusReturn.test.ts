// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { afterSettings, mayMoveFocus, reachable, shownChatBox } from './focusReturn'

afterEach(() => {
  document.body.innerHTML = ''
})

/** A shell with a sidebar button and two pages: New chat (shown) and a chat (hidden). */
function shell(welcome = false) {
  document.body.innerHTML = `
    <div class="nd">
      <aside class="nd-rail"><button id="opener">Settings</button><input id="search" /></aside>
      <main>
        <div class="yl-page" data-on>
          ${welcome ? '<section class="f-agentset-welcome"><button id="done">Done</button></section>' : ''}
          <div class="yl-chat"><div class="yl-chat__field" contenteditable="true" id="home-box"></div></div>
        </div>
        <div class="yl-page" inert>
          <div class="yl-chat"><div class="yl-chat__field" contenteditable="true" id="chat-box"></div></div>
        </div>
      </main>
    </div>`
  return document.querySelector('.nd')!
}

describe('New chat and the first-run sheet', () => {
  it('finds the shown page’s chat box, not a hidden tab’s', () => {
    expect(shownChatBox(shell())?.id).toBe('home-box')
  })

  it('finds none while the first-run sheet is up: the sheet keeps the focus', () => {
    expect(shownChatBox(shell(true))).toBeNull()
  })

  it('finds none under the theme editor’s example, which has the page', () => {
    const root = shell()
    root.querySelector('.yl-chat')!.setAttribute('inert', '')
    expect(shownChatBox(root)).toBeNull()
  })

  it('finds the box once the sheet is gone (Done)', () => {
    const root = shell(true)
    root.querySelector('.f-agentset-welcome')!.remove()
    expect(shownChatBox(root)?.id).toBe('home-box')
  })
})

describe('Settings closing', () => {
  it('gives the focus back to what opened it while that is still there', () => {
    const root = shell()
    const opener = document.getElementById('opener')
    expect(afterSettings(opener, root)).toBe(opener)
  })

  it('goes to the shown page’s chat box when the opener is gone, hidden or folded away', () => {
    const root = shell()
    const opener = document.getElementById('opener')!
    opener.remove()
    expect(afterSettings(opener, root)?.id).toBe('home-box')

    const again = shell()
    const folded = document.getElementById('opener')!
    again.querySelector('.nd-rail')!.setAttribute('inert', '')
    expect(afterSettings(folded, again)?.id).toBe('home-box')

    expect(afterSettings(null, shell())?.id).toBe('home-box')
    // The body as the opener (nothing had the focus): the box.
    expect(afterSettings(document.body, shell())?.id).toBe('home-box')
  })

  it('never on a hidden tab’s box', () => {
    expect(reachable(shell().querySelector('#chat-box'))).toBe(false)
  })
})

describe('not while the user types somewhere else', () => {
  it('moves the focus from the body or a button', () => {
    shell()
    expect(mayMoveFocus(document)).toBe(true)
    document.getElementById('opener')!.focus()
    expect(mayMoveFocus(document)).toBe(true)
  })

  it('keeps it in a field that is still there', () => {
    shell()
    document.getElementById('search')!.focus()
    expect(document.activeElement?.id).toBe('search')
    expect(mayMoveFocus(document)).toBe(false)
  })

  it('moves it from a field inside what is closing', () => {
    const root = shell()
    const page = root.querySelector('.yl-page[data-on]')!
    const box = document.getElementById('home-box')!
    box.focus()
    expect(mayMoveFocus(document, page)).toBe(true)
  })
})
