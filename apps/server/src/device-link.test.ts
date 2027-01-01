import { once } from 'node:events'
import { connect } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import {
  CALL_TIMEOUT_MS,
  decodeInvite,
  DEVICE_LINK_PATH,
  DEVICE_LINK_PROLOGUE,
  encodeInvite,
  HANDSHAKE_TIMEOUT_MS,
  isDeviceAddress,
  MAX_DEVICE_MESSAGE_BYTES,
  MessageReader,
  oneByOne,
  sendMessage,
  type DeviceHost,
} from './device-link-wire.js'
import {
  createDeviceLink,
  DEVICE_INVITE_TTL_MS,
  DeviceLinkError,
  type DeviceLink,
  type DeviceLinkOptions,
} from './device-link.js'
import { generateNoiseKeyPair, NoiseInitiator, type NoiseKeyPair } from './phone-noise.js'
import { ADDRESS_CHECK_MS } from './reachable.js'

type Disk = { state: string | undefined; key: string | undefined; keyWrites: number }
type Device = { link: DeviceLink; disk: Disk; changes: () => number }

const opened: DeviceLink[] = []

/** One computer. Passing the disk of an earlier one is that computer restarted. */
function device(label: string, options: Partial<DeviceLinkOptions> & { disk?: Disk } = {}): Device {
  const disk: Disk = options.disk ?? { state: undefined, key: undefined, keyWrites: 0 }
  let changes = 0
  const link = createDeviceLink({
    read: () => disk.state,
    write: (value) => {
      disk.state = value
    },
    keys: {
      get: () => disk.key,
      set: (value) => {
        disk.key = value
        disk.keyWrites += 1
      },
    },
    label,
    // No test asks the real network for a name.
    localName: () => undefined,
    lookup: async () => [],
    onRequest: async (_peerId, request) => ({ from: label, request }),
    onChange: () => {
      changes += 1
    },
    ...options,
  })
  opened.push(link)
  return { link, disk, changes: () => changes }
}

function peerOf({ link }: Device, direction: 'incoming' | 'outgoing') {
  const peer = link.status().peers.find((candidate) => candidate.direction === direction)
  if (!peer) throw new Error(`No ${direction} peer`)
  return peer
}

/** A Mac that may send requests to a PC. */
async function pairedDevices(options: Partial<DeviceLinkOptions> = {}) {
  const pc = device('Office PC', options)
  const mac = device('Studio Mac')
  await pc.link.listen('127.0.0.1', 0)
  await mac.link.pair(pc.link.invite())
  return { pc, mac, pcId: peerOf(mac, 'outgoing').id, macId: peerOf(pc, 'incoming').id }
}

/** Speaks the wire directly, as a program that is not this app could. */
async function rawConnection(host: DeviceHost, identity: NoiseKeyPair, prologue: Buffer) {
  const socket = new WebSocket(`ws://${host.address}:${host.port}${DEVICE_LINK_PATH}`)
  const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()))
  await once(socket, 'open')
  const initiator = new NoiseInitiator({
    staticKey: identity,
    remoteStaticKey: Buffer.from(host.publicKey, 'base64url'),
    prologue,
  })
  return { socket, closed, initiator, hello: initiator.writeMessage1(Buffer.alloc(0)) }
}

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(opened.splice(0).map((link) => link.close()))
})

describe('device link', () => {
  it('is off on loopback until the user turns it on', async () => {
    const { link, disk } = device('Office PC')
    await link.resume()
    expect(link.status()).toMatchObject({ enabled: false, address: '127.0.0.1', peers: [] })
    expect(() => link.invite()).toThrow(/turn on device access/i)
    expect(disk).toEqual({ state: undefined, key: undefined, keyWrites: 0 })
  })

  it('pairs with an invite and answers requests with the peer that asked', async () => {
    const onRequest = vi.fn(async (_peerId: string, request: unknown) => ({ got: request }))
    const { pc, mac, pcId, macId } = await pairedDevices({ onRequest })
    expect(pc.link.status().peers).toEqual([
      { id: macId, name: 'Studio Mac', direction: 'incoming', linkedAt: expect.any(Number) },
    ])
    expect(mac.link.status().peers).toEqual([
      { id: pcId, name: 'Office PC', direction: 'outgoing', linkedAt: expect.any(Number) },
    ])
    // Turning access on, then the pairing.
    expect(pc.changes()).toBe(2)
    expect(mac.changes()).toBe(1)

    await expect(mac.link.request(pcId, { job: 'status', id: 7 })).resolves.toEqual({
      got: { job: 'status', id: 7 },
    })
    expect(onRequest).toHaveBeenCalledExactlyOnceWith(macId, { job: 'status', id: 7 })
  })

  it('lets only the device that used the invite send requests', async () => {
    const { pc, macId } = await pairedDevices()
    await expect(pc.link.request(macId, 'hello')).rejects.toMatchObject({ code: 'not_paired' })
    await expect(pc.link.request('unknown', 'hello')).rejects.toMatchObject({ code: 'not_paired' })
  })

  it('answers several devices at once, each under its own id', async () => {
    const { pc, mac, pcId, macId } = await pairedDevices({
      onRequest: async (peerId, request) => ({ peerId, request }),
    })
    const laptop = device('Laptop')
    await laptop.link.pair(pc.link.invite())
    const laptopId = pc.link.status().peers.find((peer) => peer.name === 'Laptop')?.id
    expect(laptopId).not.toBe(macId)
    const answers = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        index % 2
          ? mac.link.request(pcId, index)
          : laptop.link.request(peerOf(laptop, 'outgoing').id, index),
      ),
    )
    expect(answers).toEqual(
      answers.map((_, index) => ({ peerId: index % 2 ? macId : laptopId, request: index })),
    )
  })

  it('carries messages of many records and refuses larger ones before sending', async () => {
    const onRequest = vi.fn(async (_peerId: string, request: unknown) => request)
    const { mac, pcId } = await pairedDevices({ onRequest })
    const patch = 'é'.repeat(500_000)
    await expect(mac.link.request(pcId, patch)).resolves.toBe(patch)
    await expect(
      mac.link.request(pcId, 'x'.repeat(MAX_DEVICE_MESSAGE_BYTES)),
    ).rejects.toMatchObject({ code: 'invalid' })
    expect(onRequest).toHaveBeenCalledOnce()
  })

  it('reports an answer that is too large instead of dropping the connection', async () => {
    const { mac, pcId } = await pairedDevices({
      onRequest: async () => 'x'.repeat(MAX_DEVICE_MESSAGE_BYTES),
    })
    await expect(mac.link.request(pcId, null)).rejects.toMatchObject({
      code: 'failed',
      message: expect.stringMatching(/too large/),
    })
  })

  it('tells the other device a reason only when it is meant for it', async () => {
    const { mac, pcId } = await pairedDevices({
      onRequest: async (_peerId, request) => {
        if (request === 'known') throw new DeviceLinkError('failed', 'No such check')
        throw new Error("ENOENT: '/Users/me/secret'")
      },
    })
    await expect(mac.link.request(pcId, 'known')).rejects.toMatchObject({
      code: 'failed',
      message: 'No such check',
    })
    const error = await mac.link.request(pcId, 'other').catch((reason: unknown) => reason)
    expect(error).toMatchObject({ code: 'failed' })
    expect(String(error)).not.toContain('/Users')
  })
})

describe('device invites', () => {
  it('work once, for whoever is first', async () => {
    const pc = device('Office PC')
    await pc.link.listen('127.0.0.1', 0)
    const code = pc.link.invite()
    const results = await Promise.allSettled(
      ['One', 'Two'].map((name) => device(name).link.pair(code)),
    )
    expect(results.map((result) => result.status).toSorted()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { code: 'invite_invalid' },
    })
    expect(pc.link.status().peers).toHaveLength(1)
  })

  it('end when cancelled, replaced, expired or turned off', async () => {
    const pc = device('Office PC')
    const mac = device('Studio Mac')
    await pc.link.listen('127.0.0.1', 0)
    const refused = { code: 'invite_invalid' }

    const cancelled = pc.link.invite()
    pc.link.cancelInvite()
    await expect(mac.link.pair(cancelled)).rejects.toMatchObject(refused)

    const replaced = pc.link.invite()
    pc.link.invite()
    await expect(mac.link.pair(replaced)).rejects.toMatchObject(refused)

    const expired = pc.link.invite()
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DEVICE_INVITE_TTL_MS })
    await expect(mac.link.pair(expired)).rejects.toMatchObject(refused)
    vi.useRealTimers()

    const { port } = pc.link.status()
    const stale = pc.link.invite()
    await pc.link.disable()
    await pc.link.listen('127.0.0.1', port)
    await expect(mac.link.pair(stale)).rejects.toMatchObject(refused)
    expect(pc.link.status().peers).toEqual([])
    expect(mac.link.status().peers).toEqual([])
  })

  it('never store or reveal their secret', async () => {
    const { pc, mac } = await pairedDevices()
    const { secret } = decodeInvite(pc.link.invite())
    for (const { disk, link } of [pc, mac]) {
      expect(disk.key).toHaveLength(43)
      expect(disk.state).not.toContain(disk.key)
      expect(disk.state).not.toContain(secret)
      expect(JSON.stringify(link.status())).not.toContain(disk.key)
    }
  })

  it('accept wrapped codes and refuse malformed, public or own ones', async () => {
    const pc = device('Office PC')
    const mac = device('Studio Mac')
    await pc.link.listen('127.0.0.1', 0)
    const invalid = { code: 'invalid' }
    await expect(mac.link.pair('')).rejects.toMatchObject(invalid)
    await expect(mac.link.pair('syntax-device-1.e30')).rejects.toMatchObject(invalid)
    const elsewhere = encodeInvite({ ...decodeInvite(pc.link.invite()), address: '8.8.8.8' })
    await expect(mac.link.pair(elsewhere)).rejects.toMatchObject(invalid)
    await expect(pc.link.pair(pc.link.invite())).rejects.toMatchObject(invalid)

    const code = pc.link.invite()
    await mac.link.pair(`  ${code.slice(0, 40)}\n${code.slice(40)}\n`)
    expect(mac.link.status().peers).toHaveLength(1)
  })

  it('used again by the same device keep one pairing and take the new address', async () => {
    const { pc, mac, pcId, macId } = await pairedDevices()
    const before = pc.link.status().port
    await pc.link.listen('127.0.0.1', 0)
    expect(pc.link.status().port).not.toBe(before)
    await expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'unreachable' })
    const first = peerOf(pc, 'incoming').linkedAt
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(first))
    await mac.link.pair(pc.link.invite())
    expect(peerOf(mac, 'outgoing').id).toBe(pcId)
    expect(pc.link.status().peers.map((peer) => peer.id)).toEqual([macId])
    // The only sign that the code was used.
    expect(peerOf(pc, 'incoming').linkedAt).toBeGreaterThan(first)
    await expect(mac.link.request(pcId, 1)).resolves.toMatchObject({ request: 1 })
  })
})

describe('device link recovery', () => {
  it('works again after either device restarts, without pairing again', async () => {
    const { pc, mac, pcId, macId } = await pairedDevices()
    const { port } = pc.link.status()
    await pc.link.close()
    await expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'unreachable' })

    const restartedPc = device('Office PC', { disk: pc.disk })
    expect(restartedPc.link.status().enabled).toBe(false)
    await restartedPc.link.resume()
    expect(restartedPc.link.status()).toMatchObject({ enabled: true, port })
    expect(peerOf(restartedPc, 'incoming').id).toBe(macId)
    await expect(mac.link.request(pcId, 2)).resolves.toMatchObject({ request: 2 })

    await mac.link.close()
    const restartedMac = device('Studio Mac', { disk: mac.disk })
    await expect(restartedMac.link.request(pcId, 3)).resolves.toMatchObject({ request: 3 })
    expect([pc.disk.keyWrites, mac.disk.keyWrites]).toEqual([1, 1])
  })

  it('stays off after a restart once turned off, and keeps its pairings', async () => {
    const { pc, mac, pcId } = await pairedDevices()
    await pc.link.disable()
    expect(pc.link.status()).toMatchObject({ enabled: false, peers: [{ name: 'Studio Mac' }] })
    await expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'unreachable' })
    await pc.link.close()
    const restarted = device('Office PC', { disk: pc.disk })
    await restarted.link.resume()
    expect(restarted.link.status().enabled).toBe(false)
  })

  it('reports a port in use and can resume later', async () => {
    const { pc } = await pairedDevices()
    const other = device('Office PC', { disk: { ...pc.disk } })
    await expect(other.link.resume()).rejects.toThrow(/already in use/)
    expect(other.link.status().enabled).toBe(false)
    await pc.link.close()
    await other.link.resume()
    expect(other.link.status().enabled).toBe(true)
  })

  it('does not replace a missing key that paired devices trust', async () => {
    const { pc } = await pairedDevices()
    await pc.link.close()
    const disk: Disk = { ...pc.disk, key: undefined, keyWrites: 0 }
    const restarted = device('Office PC', { disk })
    await expect(restarted.link.resume()).rejects.toThrow(/key of this device/)
    expect(disk.keyWrites).toBe(0)
  })

  it('says whether an unanswered request may have run', async () => {
    let started = () => {}
    const running = new Promise<void>((resolve) => (started = resolve))
    const { pc, mac, pcId } = await pairedDevices({
      onRequest: () => {
        started()
        return new Promise(() => undefined)
      },
    })
    const pending = mac.link.request(pcId, 'start')
    const lost = expect(pending).rejects.toMatchObject({ code: 'lost' })
    await running
    await pc.link.close()
    await lost
  })

  it('allows a 15 second call and gives up on a longer one', async () => {
    let finish: (value: string) => void = () => {}
    let started = () => {}
    const { mac, pcId } = await pairedDevices({
      onRequest: () => {
        started()
        return new Promise((resolve) => (finish = resolve))
      },
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    for (const [wait, outcome] of [
      [15_000, 'answered'],
      [CALL_TIMEOUT_MS, 'lost'],
    ] as const) {
      const running = new Promise<void>((resolve) => (started = resolve))
      const settled = mac.link
        .request(pcId, 'slow')
        .catch((error: unknown) => (error instanceof DeviceLinkError ? error.code : error))
      await running
      vi.advanceTimersByTime(wait)
      finish('answered')
      await expect(settled).resolves.toBe(outcome)
    }
  })
})

describe('a device on every address it has', () => {
  // Two addresses every computer has; on a real one they are its Wi-Fi and its tailnet.
  const WIFI = '127.0.0.1'
  const TAILNET = '::1'

  function roaming(addresses: string[], options: Parameters<typeof device>[1] = {}) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const at = { now: addresses }
    const host = device('Office PC', { addresses: () => at.now, ...options })
    const move = async (to: string[]) => {
      at.now = to
      vi.advanceTimersByTime(ADDRESS_CHECK_MS)
      await vi.waitFor(() => expect(host.link.status().addresses).toEqual(to))
    }
    return { ...host, at, move }
  }

  it('is reached at each, and goes along as they come and go', async () => {
    const pc = roaming([WIFI])
    await pc.link.listen('auto', 0)
    expect(pc.link.status()).toMatchObject({ enabled: true, auto: true, addresses: [WIFI] })
    const mac = device('Studio Mac')
    await mac.link.pair(pc.link.invite())
    const { id } = peerOf(mac, 'outgoing')
    const { port } = pc.link.status()

    await pc.move([WIFI, TAILNET])
    expect(pc.link.status().port).toBe(port)
    // The answer over the old address tells of the new one.
    await expect(mac.link.request(id, 1)).resolves.toEqual({ from: 'Office PC', request: 1 })
    await pc.move([TAILNET])
    await expect(mac.link.request(id, 2)).resolves.toEqual({ from: 'Office PC', request: 2 })

    // No network at all is not "off": it is back with the network.
    await pc.move([])
    expect(pc.link.status()).toMatchObject({ enabled: true, auto: true, addresses: [], port })
    expect(() => pc.link.invite()).toThrow(/not on a network/i)
    await expect(mac.link.request(id, 3)).rejects.toMatchObject({ code: 'unreachable' })
    await pc.move([TAILNET])
    await expect(mac.link.request(id, 4)).resolves.toEqual({ from: 'Office PC', request: 4 })
  })

  describe('with another address than the one that is known', () => {
    const LOCAL = 'Office-PC.local'

    it('is found by its name, and known there from then on', async () => {
      const pc = roaming([WIFI], { localName: () => LOCAL })
      await pc.link.listen('auto', 0)
      const lookup = vi.fn(async () => pc.at.now)
      const mac = device('Studio Mac', { lookup })
      await mac.link.pair(pc.link.invite())
      const { id } = peerOf(mac, 'outgoing')
      await mac.link.request(id, 1)
      expect(lookup).not.toHaveBeenCalled()

      // Another lease or another Wi-Fi, and nobody asked it anything in between.
      await pc.move([TAILNET])
      await expect(mac.link.request(id, 2)).resolves.toEqual({ from: 'Office PC', request: 2 })
      expect(lookup.mock.calls).toEqual([[LOCAL]])
      await expect(mac.link.request(id, 3)).resolves.toMatchObject({ request: 3 })
      expect(lookup).toHaveBeenCalledTimes(1)

      // Kept over a restart of the one that asks.
      await pc.move([WIFI])
      await mac.link.close()
      const again = device('Studio Mac', { disk: mac.disk, lookup })
      await expect(again.link.request(id, 4)).resolves.toMatchObject({ request: 4 })
    })

    it('tells its name to one that was linked before it had one to tell', async () => {
      const pc = roaming([WIFI])
      await pc.link.listen('auto', 0)
      const mac = device('Studio Mac', { lookup: async () => [TAILNET] })
      await mac.link.pair(pc.link.invite())
      const { id } = peerOf(mac, 'outgoing')
      await pc.link.close()
      const updated = roaming([WIFI], { disk: pc.disk, localName: () => LOCAL })
      await updated.link.resume()
      await mac.link.request(id, 1)
      await updated.move([TAILNET])
      await expect(mac.link.request(id, 2)).resolves.toMatchObject({ request: 2 })
    })

    it('is not taken for another that answers to its name', async () => {
      const pc = roaming([WIFI], { localName: () => LOCAL })
      await pc.link.listen('auto', 0)
      const onRequest = vi.fn(async () => 'mine')
      const other = device('Another computer', { onRequest })
      await other.link.listen(TAILNET, pc.link.status().port)
      // A public address is never tried, whoever names it.
      const mac = device('Studio Mac', { lookup: async () => ['8.8.8.8', TAILNET] })
      await mac.link.pair(pc.link.invite())
      await pc.link.close()
      await expect(mac.link.request(peerOf(mac, 'outgoing').id, 1)).rejects.toMatchObject({
        code: 'unreachable',
        message: expect.stringMatching(/firewall.*link it again with a new code/),
      })
      expect(onRequest).not.toHaveBeenCalled()
    })

    it('is given up on when nobody answers to its name', async () => {
      const pc = roaming([WIFI], { localName: () => LOCAL })
      await pc.link.listen('auto', 0)
      const silent = device('Studio Mac', { lookup: () => new Promise(() => undefined) })
      await silent.link.pair(pc.link.invite())
      const deaf = device('Laptop', { lookup: () => Promise.reject(new Error('ENOTFOUND')) })
      await deaf.link.pair(pc.link.invite())
      await pc.link.close()
      const gone = { code: 'unreachable' }
      await expect(deaf.link.request(peerOf(deaf, 'outgoing').id, 1)).rejects.toMatchObject(gone)
      await expect(silent.link.request(peerOf(silent, 'outgoing').id, 1)).rejects.toMatchObject(
        gone,
      )
    })

    it('holds up no other request while several computers are off', async () => {
      const asked: string[] = []
      const open: Array<(addresses: string[]) => void> = []
      const lookup = (name: string) => {
        asked.push(name)
        return new Promise<string[]>((resolve) => open.push(resolve))
      }
      const mac = device('Studio Mac', { lookup })
      const names = ['One.local', 'Two.local', 'Three.local']
      const all = names.map((name) => roaming([WIFI], { localName: () => name }))
      for (const pc of all) {
        await pc.link.listen('auto', 0)
        await mac.link.pair(pc.link.invite())
        await pc.link.close()
      }
      const ids = mac.link.status().peers.map(({ id }) => id)
      const everyone = () => Promise.allSettled(ids.map((id) => mac.link.request(id, 1)))

      const first = everyone()
      for (const [index, name] of names.entries()) {
        await vi.waitFor(() => expect(asked).toHaveLength(index + 1))
        // Long enough for another one to be asked for beside it, and to count as slow.
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(asked[index]).toBe(name)
        expect(asked).toHaveLength(index + 1)
        open[index]!([])
      }
      await first
      // Each was just asked for, which took a while.
      await everyone()
      expect(asked).toEqual(names)
    })

    it('asks for a name again after a slow answer once that is some time ago', async () => {
      vi.useFakeTimers()
      const ask = vi.fn(async (name: string) => {
        if (name === 'quick.local') throw new Error('ENOTFOUND')
        await new Promise((resolve) => setTimeout(resolve, 2_000))
        return [WIFI]
      })
      const find = oneByOne(ask)
      const slow = find('slow.local')
      // Behind it, and not held up by it for good.
      await vi.advanceTimersByTimeAsync(1_000)
      const quick = find('quick.local')
      await vi.advanceTimersByTimeAsync(1_000)
      await expect(slow).resolves.toEqual([WIFI])
      await expect(quick).resolves.toEqual([])
      await vi.advanceTimersByTimeAsync(39_000)
      await expect(find('slow.local')).resolves.toEqual([WIFI])
      expect(ask).toHaveBeenCalledTimes(2)
      // That took no time, as without a network: it may be there by now.
      await find('quick.local')
      expect(ask).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(1_000)
      void find('slow.local')
      await vi.advanceTimersByTimeAsync(0)
      expect(ask).toHaveBeenCalledTimes(4)
    })
  })

  it('keeps an open question going while another address comes and goes', async () => {
    let answer = (_value: string) => {}
    const pc = roaming([WIFI], { onRequest: () => new Promise((resolve) => (answer = resolve)) })
    await pc.link.listen('auto', 0)
    const mac = device('Studio Mac')
    await mac.link.pair(pc.link.invite())
    const asked = mac.link.request(peerOf(mac, 'outgoing').id, 'build')
    await vi.waitFor(() => expect(answer.length).toBe(1))
    await pc.move([WIFI, TAILNET])
    await pc.move([WIFI])
    answer('done')
    await expect(asked).resolves.toBe('done')
  })

  it('asks over one address only, however many lead there', async () => {
    const onRequest = vi.fn(async () => 'ok')
    const pc = roaming([WIFI, TAILNET], { onRequest })
    await pc.link.listen('auto', 0)
    const mac = device('Studio Mac')
    await mac.link.pair(pc.link.invite())
    for (let index = 0; index < 20; index += 1) {
      await mac.link.request(peerOf(mac, 'outgoing').id, index)
    }
    expect(onRequest).toHaveBeenCalledTimes(20)
  })

  it('makes the same code again with an address that came only when asked to', async () => {
    const pc = roaming([WIFI])
    await pc.link.listen('auto', 0)
    const first = decodeInvite(pc.link.invite())
    await pc.move([WIFI, TAILNET])
    const again = decodeInvite(pc.link.invite(true))
    expect(again).toEqual({ ...first, also: [TAILNET] })
    // Somebody who wants a code gets a new one, with its full time, also after a network change.
    await pc.move([WIFI])
    const fresh = pc.link.invite()
    expect(decodeInvite(fresh).secret).not.toBe(first.secret)
    const mac = device('Studio Mac')
    await expect(mac.link.pair(encodeInvite(first))).rejects.toMatchObject({
      code: 'invite_invalid',
    })
    await mac.link.pair(fresh)
    expect(decodeInvite(pc.link.invite(true)).secret).not.toBe(decodeInvite(fresh).secret)
  })

  it('stays on over a restart without a network, and off once turned off', async () => {
    const pc = roaming([WIFI, TAILNET])
    await pc.link.listen('auto', 0)
    const { port } = pc.link.status()
    await pc.link.close()
    // A version from before this reads its first address.
    expect(JSON.parse(pc.disk.state!)).toMatchObject({ enabled: true, address: WIFI, port })

    const again = roaming([], { disk: pc.disk })
    await again.link.resume()
    expect(again.link.status()).toMatchObject({ enabled: true, auto: true, addresses: [] })
    await again.move([WIFI])
    expect(again.link.status()).toMatchObject({ address: WIFI, port })

    await again.link.disable()
    again.at.now = [WIFI, TAILNET]
    vi.advanceTimersByTime(ADDRESS_CHECK_MS * 2)
    expect(again.link.status()).toMatchObject({ enabled: false, addresses: [] })
    expect(again.link.status().auto).toBeUndefined()
  })

  it('comes back by itself once the port it is known at is free again', async () => {
    const pc = roaming([WIFI])
    await pc.link.listen('auto', 0)
    const { port } = pc.link.status()
    await device('Studio Mac').link.pair(pc.link.invite())
    await pc.link.close()
    const other = device('The app it was updated from')
    await other.link.listen(WIFI, port)

    const again = roaming([WIFI], { disk: pc.disk })
    await expect(again.link.resume()).rejects.toThrow(/already in use/i)
    expect(again.link.status()).toMatchObject({ enabled: true, auto: true, addresses: [] })
    await other.link.close()
    await again.move([WIFI])
    expect(again.link.status().port).toBe(port)
  })

  it('goes from one address to all and back on the same port', async () => {
    const pc = roaming([WIFI, TAILNET])
    await pc.link.listen(WIFI, 0)
    const { port } = pc.link.status()
    await pc.link.listen('auto', port)
    expect(pc.link.status()).toMatchObject({ auto: true, addresses: [WIFI, TAILNET], port })
    await pc.link.listen(WIFI, port)
    expect(pc.link.status()).toMatchObject({ addresses: [WIFI], port })
    expect(pc.link.status().auto).toBeUndefined()
  })

  it('takes the next port when its own is taken, but never once devices know it', async () => {
    const other = device('Another app')
    await other.link.listen(WIFI, 0)
    const { port } = other.link.status()
    const pc = roaming([WIFI])
    await pc.link.listen('auto', port)
    const mine = pc.link.status().port
    expect(mine).toBeGreaterThan(port)
    await device('Studio Mac').link.pair(pc.link.invite())
    await pc.link.disable()
    await expect(pc.link.listen('auto', port)).rejects.toThrow(/already in use/i)
    await pc.link.listen('auto', mine)
    expect(pc.link.status().port).toBe(mine)
  })
})

describe('device link revocation', () => {
  it('cuts an open request and refuses the device from then on', async () => {
    let started = () => {}
    const running = new Promise<void>((resolve) => (started = resolve))
    const onRequest = vi.fn(() => {
      started()
      return new Promise(() => undefined)
    })
    const { pc, mac, pcId, macId } = await pairedDevices({ onRequest })
    const cut = expect(mac.link.request(pcId, 'watch')).rejects.toMatchObject({ code: 'lost' })
    await running
    await pc.link.forget(macId)
    await cut
    expect(pc.link.status().peers).toEqual([])

    await expect(mac.link.request(pcId, 'again')).rejects.toMatchObject({ code: 'not_paired' })
    await expect(mac.link.request(pcId, 'x'.repeat(1_000_000))).rejects.toMatchObject({
      code: 'not_paired',
    })
    expect(onRequest).toHaveBeenCalledOnce()

    await pc.link.close()
    const restarted = device('Office PC', { disk: pc.disk, onRequest })
    await restarted.link.resume()
    await expect(mac.link.request(pcId, 'again')).rejects.toMatchObject({ code: 'not_paired' })
    expect(onRequest).toHaveBeenCalledOnce()

    // Pairing again is a new decision, so nothing granted to the old id carries over.
    await mac.link.pair(restarted.link.invite())
    expect(peerOf(restarted, 'incoming').id).not.toBe(macId)
  })

  it('leaves other devices connected', async () => {
    const { pc, macId } = await pairedDevices()
    const laptop = device('Laptop')
    await laptop.link.pair(pc.link.invite())
    await pc.link.forget(macId)
    await expect(laptop.link.request(peerOf(laptop, 'outgoing').id, 1)).resolves.toMatchObject({
      request: 1,
    })
  })

  it('holds even when it cannot be saved', async () => {
    let full = false
    const disk: Disk = { state: undefined, key: undefined, keyWrites: 0 }
    const { pc, mac, pcId, macId } = await pairedDevices({
      write: (value) => {
        if (full) throw new Error('disk full')
        disk.state = value
      },
    })
    full = true
    await expect(pc.link.forget(macId)).rejects.toThrow('disk full')
    await expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'not_paired' })
    await expect(pc.link.disable()).rejects.toThrow('disk full')
    expect(pc.link.status().enabled).toBe(false)
    await expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'unreachable' })
  })

  it('stops this device asking a host it removed', async () => {
    let started = () => {}
    const running = new Promise<void>((resolve) => (started = resolve))
    const { mac, pcId } = await pairedDevices({
      onRequest: () => {
        started()
        return new Promise(() => undefined)
      },
    })
    const cut = expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'closed' })
    await running
    await mac.link.forget(pcId)
    await cut
    await expect(mac.link.request(pcId, 1)).rejects.toMatchObject({ code: 'not_paired' })
  })
})

describe('device link strangers', () => {
  async function listening() {
    const onRequest = vi.fn(async () => 'answered')
    const pc = device('Office PC', { onRequest })
    await pc.link.listen('127.0.0.1', 0)
    const { secret, ...host } = decodeInvite(pc.link.invite())
    return { pc, host, secret, onRequest }
  }

  it('refuses browsers, other paths and plain web requests', async () => {
    const { host } = await listening()
    const base = `127.0.0.1:${host.port}`
    for (const [path, headers] of [
      [DEVICE_LINK_PATH, { origin: 'http://127.0.0.1:5184' }],
      [DEVICE_LINK_PATH, { origin: 'null' }],
      ['/link', {}],
      ['/', {}],
    ] as const) {
      const socket = new WebSocket(`ws://${base}${path}`, { headers })
      const [error] = await once(socket, 'error').catch((reason: unknown) => [reason])
      expect(String(error)).toContain('403')
    }
    expect((await fetch(`http://${base}${DEVICE_LINK_PATH}`)).status).toBe(404)
  })

  it('refuses the phone handshake, a wrong host key and text frames', async () => {
    const { host, onRequest } = await listening()
    const stranger = generateNoiseKeyPair()
    const phone = await rawConnection(host, stranger, Buffer.from('tastecode-link/1'))
    phone.socket.send(phone.hello)
    await phone.closed
    const publicKey = generateNoiseKeyPair().publicKey.toString('base64url')
    const wrongKey = await rawConnection({ ...host, publicKey }, stranger, DEVICE_LINK_PROLOGUE)
    wrongKey.socket.send(wrongKey.hello)
    await wrongKey.closed
    const text = await rawConnection(host, stranger, DEVICE_LINK_PROLOGUE)
    text.socket.send('{"type":"request"}')
    await text.closed
    expect(onRequest).not.toHaveBeenCalled()
  })

  it('does not answer an unpaired key, and a replayed hello pairs nobody', async () => {
    const { pc, host, onRequest } = await listening()
    const raw = await rawConnection(host, generateNoiseKeyPair(), DEVICE_LINK_PROLOGUE)
    raw.socket.send(raw.hello)
    const [welcome] = await once(raw.socket, 'message')
    const { session } = raw.initiator.readMessage2(welcome)
    const request = Buffer.from(JSON.stringify({ type: 'request', payload: 'run' }))
    sendMessage(raw.socket, session.send, request, () => undefined)
    const [frame] = await once(raw.socket, 'message')
    const answer = new MessageReader(session.receive).push(frame)
    expect(JSON.parse(String(answer))).toMatchObject({ ok: false, code: 'not_paired' })
    await raw.closed

    const replay = await rawConnection(host, generateNoiseKeyPair(), DEVICE_LINK_PROLOGUE)
    replay.socket.send(raw.hello)
    await once(replay.socket, 'message')
    replay.socket.send(Buffer.alloc(200))
    await replay.closed
    expect(onRequest).not.toHaveBeenCalled()
    expect(pc.link.status().peers).toEqual([])
  })

  it('drops connections that never finish the handshake', async () => {
    const { host } = await listening()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const silent = await rawConnection(host, generateNoiseKeyPair(), DEVICE_LINK_PROLOGUE)
    const stalled = await rawConnection(host, generateNoiseKeyPair(), DEVICE_LINK_PROLOGUE)
    stalled.socket.send(stalled.hello)
    await once(stalled.socket, 'message')
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS)
    await Promise.all([silent.closed, stalled.closed])
  })

  it('closes with connections of every kind still open', async () => {
    const { pc, host } = await listening()
    const tcp = connect(host.port, '127.0.0.1')
    await once(tcp, 'connect')
    const silent = await rawConnection(host, generateNoiseKeyPair(), DEVICE_LINK_PROLOGUE)
    await pc.link.close()
    await silent.closed
    expect(pc.link.status().enabled).toBe(false)
    await expect(pc.link.listen('127.0.0.1', 0)).rejects.toMatchObject({ code: 'closed' })
    expect(() => pc.link.invite()).toThrow(DeviceLinkError)
  })
})

describe('device addresses', () => {
  it('are plain loopback, local network or tailnet IPs', () => {
    for (const address of [
      '127.0.0.1',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.20',
      '100.64.0.1',
      '100.127.255.254',
      '::1',
      'fd7a:115c:a1e0::1',
      '::ffff:192.168.1.20',
    ]) {
      expect(isDeviceAddress(address), address).toBe(true)
    }
    for (const address of [
      '',
      'localhost',
      '0.0.0.0',
      '::',
      '8.8.8.8',
      '172.32.0.1',
      '100.128.0.1',
      '169.254.169.254',
      'fe80::1',
      'fd00::1%en0',
      'fc::1',
      '2001:4860:4860::8888',
      '::ffff:8.8.8.8',
    ]) {
      expect(isDeviceAddress(address), address).toBe(false)
    }
  })

  it('are the only ones it listens on', async () => {
    const { link } = device('Office PC')
    for (const [address, port] of [
      ['0.0.0.0', 0],
      ['localhost', 0],
      ['8.8.8.8', 0],
      ['127.0.0.1', -1],
      ['127.0.0.1', 70_000],
    ] as const) {
      await expect(link.listen(address, port)).rejects.toMatchObject({ code: 'invalid' })
    }
    expect(link.status().enabled).toBe(false)
  })
})
