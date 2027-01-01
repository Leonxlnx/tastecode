// @vitest-environment happy-dom
import type { PhoneState } from '@yolren/contracts'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { typeInto } from '../../settings/Form.test-support'
import { searchSettings } from '../../settings/SettingsSearch'

const fake = vi.hoisted(() => ({ send: vi.fn(), phone: {} as PhoneState }))
vi.mock('../../host', () => ({
  host: { engine: true, available: true, send: fake.send, on: () => () => {} },
  shellName: () => 'Explorer',
  request: () => new Promise(() => {}),
  revealEntry: () => {},
}))
vi.mock('../../system', async (original) => ({ ...(await original<object>()), WINDOWS: true }))
vi.mock('../../running', () => ({ drawRunning: () => () => {} }))
vi.mock('./phone', async (original) => ({
  ...(await original<object>()),
  usePhone: () => fake.phone,
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

await import('../../Settings')
const { Phone } = await import('../../settings/Phone')
const { closeInnermost } = await import('../../settings/escape')
const { usePhoneActions } = await import('./palette')
const { onSettingsAsk } = await import('../../settingsAsk')

it('opens pairing from the palette without replacing a live code', () => {
  const page = document.createElement('div')
  const root = createRoot(page)
  const open = vi.fn()
  const stop = onSettingsAsk(open)
  function Actions() {
    const [item] = usePhoneActions()
    return item && <button onClick={item.run}>{item.label}</button>
  }
  try {
    fake.phone = { ...fake.phone, available: false }
    act(() => root.render(<Actions />))
    expect(page.querySelector('button')).toBeNull()
    fake.phone = { ...fake.phone, available: true }
    act(() => root.render(<Actions />))
    fake.send.mockClear()
    act(() => page.querySelector('button')!.click())
    expect(open).toHaveBeenCalledWith('phone')
    fake.phone = { ...fake.phone, pairing: { uri: 'test', expiresAt: Date.now() + 60000 } }
    act(() => root.render(<Actions />))
    act(() => page.querySelector('button')!.click())
    expect(open).toHaveBeenCalledTimes(2)
    expect(fake.send.mock.calls).toEqual([[{ type: 'phone.pair' }]])
  } finally {
    fake.send.mockClear()
    stop()
    act(() => root.unmount())
  }
})

it('finds Phone by the words used on either device', () => {
  for (const word of ['phone', 'iPhone', 'mobile', 'pair', 'QR', 'remote']) {
    expect(searchSettings(word, [{ id: 'phone', label: 'Phone' }]).length).toBeGreaterThan(0)
  }
})

it('pairs in one press, renews expired codes and says where it works while listening', () => {
  const page = document.createElement('div')
  const root = createRoot(page)
  const show = (state: Partial<PhoneState>) => {
    fake.phone = {
      known: true,
      available: true,
      enabled: false,
      listening: false,
      serverName: 'Studio',
      port: 4317,
      addresses: [],
      devices: [],
      ...state,
    }
    act(() => root.render(<Phone />))
  }
  try {
    show({})
    expect(fake.send).not.toHaveBeenCalledWith({ type: 'phone.enable', on: true })
    expect(fake.send).not.toHaveBeenCalledWith({ type: 'phone.pair' })
    // Nothing to decide first: one button, no switch and no networks.
    expect(page.querySelectorAll('button')).toHaveLength(1)
    const pair = page.querySelector('button')!
    expect(pair.textContent).toBe('Show code')
    // Nobody can get the app by themselves yet, and that is said before anything is turned on.
    const honest = 'It isn’t in the App Store yet.'
    expect(page.textContent).toContain(honest)
    act(() => pair.click())
    expect(fake.send).toHaveBeenLastCalledWith({ type: 'phone.pair' })
    show({
      enabled: true,
      listening: true,
      addresses: [{ host: '192.168.1.15', kind: 'lan' }],
      pairing: { uri: 'tastecode://pair?test', expiresAt: Date.now() + 60000 },
    })
    expect(page.querySelector('.f-phone-qr')).toBeTruthy()
    expect(page.querySelectorAll('.f-where-steps li')).toHaveLength(3)
    // Beside the code only: once on the page is enough.
    expect(page.textContent?.split('If Windows asks')).toHaveLength(2)
    expect(page.textContent).toContain(honest)
    expect(page.textContent).not.toContain('192.168.1.15')
    expect(page.textContent).toContain('Nothing to set upReady')
    // No Tailscale: the one line that says what to do is the button that goes there.
    const get = page.querySelector<HTMLButtonElement>('.f-set__go')!
    expect(get.textContent).toContain('sign in to the same account on both')
    fake.send.mockClear()
    act(() => get.click())
    expect(fake.send.mock.calls).toEqual([
      [{ type: 'link.open', url: 'https://tailscale.com/download' }],
    ])
    show({
      enabled: true,
      listening: true,
      addresses: [{ host: '100.101.2.3', kind: 'tailscale' }],
    })
    expect(page.querySelector('.f-set__go')).toBeNull()
    expect(page.textContent).toContain('Connect this computer to your Wi-FiNo network')
    expect(page.textContent).toContain('with the same accountReady')
    show({ enabled: true, listening: true, expired: true })
    expect(page.querySelector('.f-phone-qr')).toBeNull()
    expect(page.querySelector('button')?.textContent).toContain('Get a new code')
    fake.send.mockClear()
    act(() => page.querySelector('button')!.click())
    expect(fake.send.mock.calls).toEqual([[{ type: 'phone.pair' }]])
    const error = 'Port is busy'
    show({ enabled: true, error, failed: { action: 'pair', error } })
    expect(page.querySelectorAll('[role=alert]')).toHaveLength(1)
    expect(page.textContent).not.toContain('Where it works')
  } finally {
    act(() => root.unmount())
  }
})

it('keeps the keyboard in the row: into the name, back out, and Escape closes only that', async () => {
  const page = document.createElement('div')
  document.body.append(page)
  const root = createRoot(page)
  const button = (text: string) =>
    Array.from(page.querySelectorAll('button')).find((item) => item.textContent === text)!
  fake.phone = {
    known: true,
    available: true,
    enabled: true,
    listening: true,
    serverName: 'Studio',
    port: 1,
    addresses: [],
    devices: [{ id: 'two', name: 'iPhone', connected: true, pairedAt: 1 }],
  }
  try {
    act(() => root.render(<Phone />))
    act(() => page.querySelector<HTMLButtonElement>('.yl-set__account button')!.click())
    button('Rename').focus()
    act(() => button('Rename').click())
    // The form stands where the row was, with the caret in the name.
    const waits = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 280)))
    await waits()
    expect(page.querySelector('.yl-set__row')).toBeNull()
    expect(document.activeElement).toBe(page.querySelector('.f-form__title'))
    // The phones are read again and again: that never takes the keyboard from where it went on to.
    button('Save').focus()
    fake.phone = { ...fake.phone, devices: [{ ...fake.phone.devices[0]!, connected: false }] }
    act(() => root.render(<Phone />))
    expect(document.activeElement?.textContent).toBe('Save')
    act(() => expect(closeInnermost()).toBe(true))
    await waits()
    expect(page.querySelector('form')).toBeNull()
    expect(document.activeElement).toBe(page.querySelector('.yl-set__row'))
    expect(page.contains(document.activeElement)).toBe(true)
    button('Remove').focus()
    act(() => button('Remove').click())
    expect(document.activeElement?.textContent).toBe('Cancel')
    act(() => expect(closeInnermost()).toBe(true))
    expect(document.activeElement?.textContent).toBe('Remove')
    expect(closeInnermost()).toBe(false)
  } finally {
    act(() => root.unmount())
    page.remove()
  }
})

it('uses a local phone name and confirms removal with that name', async () => {
  const page = document.createElement('div')
  const root = createRoot(page)
  const button = (text: string) =>
    Array.from(page.querySelectorAll('button')).find((item) => item.textContent === text)!
  fake.phone = {
    known: true,
    available: true,
    enabled: true,
    listening: true,
    serverName: 'Studio',
    port: 1,
    addresses: [],
    devices: [{ id: 'one', name: 'iPhone', connected: true, pairedAt: 1 }],
  }
  try {
    act(() => root.render(<Phone />))
    act(() => page.querySelector<HTMLButtonElement>('.yl-set__account button')!.click())
    act(() => button('Rename').click())
    await typeInto(page.querySelector<HTMLElement>('.f-form__title')!, 'Travel')
    act(() => {
      page
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(page.querySelector('.yl-set__name')?.textContent).toBe('Travel')
    act(() => button('Remove').click())
    expect(page.textContent).toContain('Remove Travel?')
    act(() => button('Remove').click())
    expect(fake.send).toHaveBeenLastCalledWith({ type: 'phone.remove', device: 'one' })
  } finally {
    localStorage.removeItem('phone.label.one')
    act(() => root.unmount())
  }
})
