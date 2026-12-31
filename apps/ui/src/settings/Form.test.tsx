// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../running', () => ({ drawRunning: () => () => {} }))

import { closeInnermost, useEscapeCloses } from './escape'
import { AddRow, Form, InPlace, Line, Text, Title } from './Form'
import { fieldIn, pressKey, typeInto } from './Form.test-support'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let page: HTMLElement
const sent = vi.fn()
beforeEach(() => {
  sent.mockReset()
  page = document.createElement('div')
  document.body.append(page)
  root = createRoot(page)
})
afterEach(() => {
  act(() => root.unmount())
  page.remove()
})
const folded = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))
const field = (label: string) => fieldIn(page, label)

function Sheet({ busy = false, onCancel }: { busy?: boolean; onCancel?: () => void }) {
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [words, setWords] = useState('')
  const wrong = address !== '' && !address.startsWith('https://')
  return (
    <Form
      name="Add one"
      verb="Add"
      ok={name !== '' && address !== '' && words !== '' && !wrong}
      busy={busy}
      onSubmit={() => sent(name, address, words)}
      onCancel={onCancel ?? (() => {})}
    >
      <Title value={name} placeholder="Name" need focus onChange={setName} />
      <Line
        label="Address"
        value={address}
        placeholder=""
        error={wrong && 'It needs https.'}
        onChange={setAddress}
      />
      <Text label="Prompt" value={words} placeholder="" onChange={setWords} />
    </Form>
  )
}

describe('a form of Settings', () => {
  it('goes on to what is missing on Enter, and is sent once nothing is', async () => {
    act(() => root.render(<Sheet />))
    await folded()
    expect(document.activeElement).toBe(field('Name'))
    await pressKey(field('Name'), 'Enter')
    expect(document.activeElement).toBe(field('Name'))
    await typeInto(field('Name'), 'One')
    await pressKey(field('Name'), 'Enter')
    expect(document.activeElement).toBe(field('Address'))
    await typeInto(field('Address'), 'example.com')
    await pressKey(field('Address'), 'Enter')
    expect(document.activeElement, 'what is wrong comes before what is empty').toBe(
      field('Address'),
    )
    await typeInto(field('Address'), 'https://example.com')
    await pressKey(field('Address'), 'Enter')
    expect(document.activeElement).toBe(field('Prompt'))
    expect(sent).not.toHaveBeenCalled()
    await typeInto(field('Prompt'), 'Do it')
    await pressKey(field('Name'), 'Enter')
    expect(sent).toHaveBeenCalledExactlyOnceWith('One', 'https://example.com', 'Do it')
  })

  it('keeps Enter for a new line in words that run on, and sends them with Ctrl or ⌘', async () => {
    act(() => root.render(<Sheet />))
    await typeInto(field('Name'), 'One')
    await typeInto(field('Address'), 'https://example.com')
    await typeInto(field('Prompt'), 'Do it')
    await pressKey(field('Prompt'), 'Enter')
    // An input method takes its own Enter.
    await pressKey(field('Name'), 'Enter', { isComposing: true })
    expect(sent).not.toHaveBeenCalled()
    await pressKey(field('Prompt'), 'Enter', { ctrlKey: true })
    await pressKey(field('Prompt'), 'Enter', { metaKey: true })
    expect(sent).toHaveBeenCalledTimes(2)
  })

  it('is put away by Escape, but by a second one once something was written', async () => {
    const away = vi.fn()
    act(() => root.render(<Sheet onCancel={away} />))
    await pressKey(field('Name'), 'Escape', { isComposing: true })
    expect(away).not.toHaveBeenCalled()
    await pressKey(field('Name'), 'Escape')
    expect(away).toHaveBeenCalledOnce()
    await typeInto(field('Prompt'), 'A long one')
    await pressKey(field('Prompt'), 'Escape')
    expect(away).toHaveBeenCalledOnce()
    // The next one is Settings' own, which closes the innermost (escape.ts); Enter is a press on it.
    expect(document.activeElement?.textContent).toBe('Cancel')
    expect(field('Prompt').value).toBe('A long one')
  })

  it('keeps what was written on one Escape, also with the keyboard on no field of it', async () => {
    const away = vi.fn()
    function Page() {
      useEscapeCloses(true, away)
      return <Sheet onCancel={away} />
    }
    act(() => root.render(<Page />))
    await folded()
    await typeInto(field('Prompt'), 'A long one')
    // A press on the sheet itself, or a choice that was made: no field has the keyboard then.
    act(() => (document.activeElement as HTMLElement).blur())
    act(() => void closeInnermost())
    expect(away).not.toHaveBeenCalled()
    expect(document.activeElement?.textContent).toBe('Cancel')
    act(() => void closeInnermost())
    expect(away).toHaveBeenCalledOnce()
  })

  it('lets what was opened after it close first', async () => {
    const away = vi.fn()
    const answered = vi.fn()
    function Page({ asking }: { asking: boolean }) {
      useEscapeCloses(true, away)
      useEscapeCloses(asking, answered)
      return <Sheet onCancel={away} />
    }
    act(() => root.render(<Page asking={false} />))
    await folded()
    await typeInto(field('Prompt'), 'A long one')
    act(() => root.render(<Page asking />))
    act(() => void closeInnermost())
    expect(answered).toHaveBeenCalledOnce()
    act(() => root.render(<Page asking={false} />))
    act(() => void closeInnermost())
    expect(away).not.toHaveBeenCalled()
    expect(document.activeElement?.textContent).toBe('Cancel')
  })

  it('is not sent twice while it is on its way', async () => {
    act(() => root.render(<Sheet />))
    await typeInto(field('Name'), 'One')
    await typeInto(field('Address'), 'https://example.com')
    await typeInto(field('Prompt'), 'Do it')
    act(() => root.render(<Sheet busy />))
    await pressKey(field('Name'), 'Enter')
    expect(sent).not.toHaveBeenCalled()
    expect(page.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true)
  })

  it('says at the field what is wrong with it, also to a screen reader', async () => {
    act(() => root.render(<Sheet />))
    await typeInto(field('Address'), 'example.com')
    expect(field('Address').getAttribute('aria-invalid')).toBe('true')
    const why = document.getElementById(field('Address').getAttribute('aria-describedby')!)
    expect(why?.textContent).toBe('It needs https.')
  })
})

describe('where a form stands', () => {
  it('takes the place of the row that opened it, which is out of reach meanwhile', async () => {
    function List() {
      const [open, setOpen] = useState(false)
      return (
        <AddRow label="Add one" end="None yet" open={open} onOpen={() => setOpen(true)}>
          <Sheet onCancel={() => setOpen(false)} />
        </AddRow>
      )
    }
    act(() => root.render(<List />))
    const add = page.querySelector<HTMLElement>('.yl-set__add')!
    expect(add.textContent).toBe('Add oneNone yet')
    await act(async () => add.click())
    expect(page.querySelector('form')).not.toBeNull()
    expect(add.closest('[inert]')).not.toBeNull()
    await act(async () => page.querySelector<HTMLElement>('.f-form__cancel')!.click())
    await folded()
    expect(page.querySelector('form')).toBeNull()
    expect(add.closest('[inert]')).toBeNull()
  })

  it('takes the place of the row it changes, and gives the keyboard back to it', async () => {
    const draw = (open: boolean) =>
      act(() =>
        root.render(
          <InPlace form={open && <Sheet />}>
            <button className="yl-set__row">One</button>
          </InPlace>,
        ),
      )
    draw(false)
    page.querySelector<HTMLElement>('.yl-set__row')!.focus()
    draw(true)
    await folded()
    expect(page.querySelector('.yl-set__row')).toBeNull()
    expect(document.activeElement).toBe(field('Name'))
    draw(false)
    await folded()
    expect(page.querySelector('form')).toBeNull()
    expect(document.activeElement).toBe(page.querySelector('.yl-set__row'))
  })
})
