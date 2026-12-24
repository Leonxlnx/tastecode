import { describe, expect, it, vi } from 'vitest'

vi.mock('../../modules/tastecode-link', () => ({ TasteLink: {} }))

const { decodeBase64Url, orderedHosts, PairingLinkError, parsePairingLink } =
  await import('./pairing')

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
    expect(() => parsePairingLink(link({ ...payload, v: 2 }), 1_000)).toThrow(/newer TasteCode/)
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

  it('tries the address that worked last first', () => {
    const pairing = { name: 'Mac', key, port: 1, hosts: ['a.local', '10.0.0.2', '100.64.0.9'] }
    expect(orderedHosts({ ...pairing, lastHost: '100.64.0.9' })).toEqual([
      '100.64.0.9',
      'a.local',
      '10.0.0.2',
    ])
    expect(orderedHosts({ ...pairing, lastHost: 'gone' })).toEqual(pairing.hosts)
  })
})
