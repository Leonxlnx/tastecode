import { describe, expect, it, vi } from 'vitest'

import { Store } from '../store'
import type { Pairing } from './pairing'

const readPairing = vi.hoisted(() => vi.fn<() => string | null>())
const writePairing = vi.hoisted(() => vi.fn<(json: string) => void>())
const forgetPairing = vi.hoisted(() => vi.fn())
vi.mock('../../modules/tastecode-link', () => ({
  TasteLink: { readPairing, writePairing, forgetPairing },
}))

const {
  cancelPairing,
  decodeBase64Url,
  knownHosts,
  orderedHosts,
  PairingLinkError,
  parsePairingLink,
} = await import('./pairing')

const key = 'z74F_ghPH4LK_z9BA7dTR8HHnDAhxJ0q3ao9RvvJxXU'

function base64Url(text: string): string {
  const binary = Array.from(new TextEncoder().encode(text), (byte) =>
    String.fromCharCode(byte),
  ).join('')
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function link(payload: Record<string, unknown>): string {
  return `tastecode://pair?p=${base64Url(JSON.stringify(payload))}`
}

const payload = {
  v: 1,
  name: 'Karol’s Mac',
  key,
  port: 4317,
  hosts: ['studio.local', '192.168.1.20'],
  secret: key,
  expiresAt: 2_000,
}

describe('pairing links', () => {
  it('reads what the desktop puts in the code, including non-ASCII names', () => {
    expect(parsePairingLink(link(payload), 1_000)).toEqual({
      name: 'Karol’s Mac',
      key,
      port: 4317,
      hosts: ['studio.local', '192.168.1.20'],
      secret: key,
    })
  })

  it('finds a pasted link inside the message it was sent in', () => {
    const pasted = `Pair my phone:\n${link(payload)}\nThanks`
    expect(parsePairingLink(pasted, 1_000).key).toBe(key)
    expect(parsePairingLink(`  ${link(payload)}\n`, 1_000).name).toBe('Karol’s Mac')
  })

  it('refuses anything else with a sentence the screen can show', () => {
    expect(() => parsePairingLink('https://example.com', 1_000)).toThrow(PairingLinkError)
    expect(() => parsePairingLink(link({}), 1_000)).toThrow(/not a Syntax pairing code/)
    expect(() => parsePairingLink(link({ ...payload, v: 2 }), 1_000)).toThrow(/newer pairing code/)
    expect(() => parsePairingLink(link({ ...payload, hosts: [] }), 1_000)).toThrow(/incomplete/)
    expect(() => parsePairingLink(link({ ...payload, key: 'short' }), 1_000)).toThrow(/incomplete/)
    expect(() => parsePairingLink(link(payload), 3_000)).toThrow(/expired/)
    expect(() => parsePairingLink('tastecode://pair?p=!!!', 1_000)).toThrow(PairingLinkError)
  })

  it('decodes base64url without the platform decoders', () => {
    expect(decodeBase64Url(base64Url('Grüße, 世界'))).toBe('Grüße, 世界')
  })

  it.each([
    { port: 0 },
    { port: -1 },
    { port: 65536 },
    { port: 1.5 },
    { name: '' },
    { name: 'a'.repeat(121) },
    { key: 'A'.repeat(43) },
    { key: key.slice(0, -1) + 'B' },
    { hosts: Array(17).fill('mac.local') },
    { hosts: ['mac.local/#'] },
    { hosts: ['user@mac.local'] },
    { hosts: ['192.168.0.1:8080'] },
    { hosts: ['198.51.100.1'] },
    { hosts: ['192.168.1.256'] },
    { hosts: ['10.0.0.01'] },
    { hosts: ['.local'] },
    { expiresAt: undefined },
    { expiresAt: 'later' },
    { expiresAt: 1000 },
  ])('does not trust an invalid address or code (%#)', (change) => {
    expect(() => parsePairingLink(link({ ...payload, ...change }), 1000)).toThrow(PairingLinkError)
  })

  it('accepts a LAN and a tailnet address together', () => {
    const hosts = ['Studio-Mac.local', '10.0.0.1', '172.31.0.1', '100.64.1.1']
    expect(parsePairingLink(link({ ...payload, hosts }), 1000).hosts).toEqual(hosts)
  })

  it('tries the local network first on Wi-Fi and Tailscale first away from it', () => {
    const pairing = { name: 'Mac', key, port: 1, hosts: ['a.local', '10.0.0.2', '100.64.0.9'] }
    expect(orderedHosts({ ...pairing, lastHost: '10.0.0.2' })).toEqual([
      '10.0.0.2',
      'a.local',
      '100.64.0.9',
    ])
    // The last link ran over Tailscale; at home again, the local network still leads.
    expect(orderedHosts({ ...pairing, lastHost: '100.64.0.9' })).toEqual(pairing.hosts)
    expect(orderedHosts({ ...pairing, lastHost: 'gone' })).toEqual(pairing.hosts)
    expect(orderedHosts({ ...pairing, lastHost: '10.0.0.2' }, { away: true })).toEqual([
      '100.64.0.9',
      '10.0.0.2',
      'a.local',
    ])
    // On a network where Tailscale is known to be what works, it goes first.
    expect(orderedHosts(pairing, { lead: '100.64.0.9' })).toEqual([
      '100.64.0.9',
      'a.local',
      '10.0.0.2',
    ])
  })

  it('keeps the last Tailscale address while the computer has none, but no old local one', () => {
    expect(knownHosts('10.0.0.7', ['a.local', '10.0.0.7'], ['10.0.0.2', '100.64.0.9'])).toEqual([
      '10.0.0.7',
      'a.local',
      '100.64.0.9',
    ])
    expect(knownHosts('10.0.0.7', ['100.64.0.10'], ['100.64.0.9'])).toEqual([
      '10.0.0.7',
      '100.64.0.10',
    ])
  })
})

describe('cancelling setup', () => {
  const saved = { name: payload.name, key, port: payload.port, hosts: payload.hosts }

  it.each([undefined, saved])('restores only the previous pin (%#)', (previous) => {
    readPairing.mockReturnValue(previous ? JSON.stringify(previous) : null)
    const pairing = new Store<Pairing | undefined>(parsePairingLink(link(payload), 1_000))
    const connection = { start: vi.fn(), stop: vi.fn() }
    cancelPairing(pairing, connection)
    expect(connection.stop).toHaveBeenCalledOnce()
    expect(pairing.get()).toEqual(previous)
    if (previous) expect(connection.start).toHaveBeenCalledWith(previous)
    else expect(connection.start).not.toHaveBeenCalled()
  })

  it('ignores a late cancel after the computer has accepted the phone', () => {
    const pairing = new Store<Pairing | undefined>(saved)
    const connection = { start: vi.fn(), stop: vi.fn() }
    cancelPairing(pairing, connection)
    expect(connection.stop).not.toHaveBeenCalled()
    expect(pairing.get()).toBe(saved)
  })
})

it('migrates a single pin, switches without duplicates and forgets only the chosen computer', async () => {
  const { savedComputers, savePairing, removePairing } = await import('./pairing')
  const first = { name: 'Mac', key, port: 1, hosts: ['a.local'] }
  const second = { ...first, name: 'PC', key: 'B'.repeat(42) + 'A' }
  readPairing.mockReturnValue(JSON.stringify(first))
  writePairing.mockImplementation((value) => {
    readPairing.mockReturnValue(value)
  })
  expect(savedComputers()).toEqual([first])
  savePairing({ ...second, secret: key })
  expect(savedComputers()).toEqual([first])
  savePairing(second)
  expect(savedComputers()).toEqual([second, first])
  savePairing({ ...first, label: 'Work' })
  expect(savedComputers()).toEqual([{ ...first, label: 'Work' }, second])
  expect(removePairing(first.key)).toEqual(second)
  expect(savedComputers()).toEqual([second])
  expect(forgetPairing).not.toHaveBeenCalled()
  removePairing(second.key)
  expect(forgetPairing).toHaveBeenCalledOnce()
})

it('does not rotate the device key when the saved pin cannot be read', async () => {
  const { removePairing } = await import('./pairing')
  readPairing.mockReturnValue(null)
  forgetPairing.mockClear()
  expect(() => removePairing(key)).toThrow(/Unlock/)
  expect(forgetPairing).not.toHaveBeenCalled()
})

it('does not replace unreadable pairings or prune their waiting messages', async () => {
  const { savePairing, removePairing, readComputers } = await import('./pairing')
  const first = { name: 'Mac', key, port: 1, hosts: ['a.local'] }
  writePairing.mockClear()
  forgetPairing.mockClear()
  for (const record of ['{', JSON.stringify({ ...first, others: [{}] })]) {
    readPairing.mockReturnValue(record)
    expect(readComputers()).toBeUndefined()
    expect(() => savePairing(first)).toThrow()
    expect(() => removePairing(key)).toThrow()
  }
  expect(writePairing).not.toHaveBeenCalled()
  expect(forgetPairing).not.toHaveBeenCalled()
  readPairing.mockImplementationOnce(() => {
    throw Error('Locked')
  })
  expect(readComputers()).toBeUndefined()
})
