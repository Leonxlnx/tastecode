/**
 * Where another device can reach this computer: its addresses on the local network and on a
 * tailnet, in the order worth trying. Shared by phone access and by devices.
 */
import { isIPv4 } from 'node:net'
import os, { type NetworkInterfaceInfo } from 'node:os'

export type NetworkInterfaces = () => NodeJS.Dict<NetworkInterfaceInfo[]>
export type ReachableAddress = { host: string; kind: 'lan' | 'tailscale' }

/** How often an address that came or went is noticed while something listens. */
export const ADDRESS_CHECK_MS = 4_000

function ipv4Number(address: string): number {
  return address.split('.').reduce((total, part) => total * 256 + Number(part), 0)
}

export function inRange(address: string, base: string, bits: number): boolean {
  const mask = bits === 0 ? 0 : 2 ** 32 - 2 ** (32 - bits)
  return (ipv4Number(address) & mask) >>> 0 === (ipv4Number(base) & mask) >>> 0
}

/** The name a computer answers to on its local network, whatever address it has there. */
export function localName(hostname = os.hostname()): string | undefined {
  const name = hostname.replace(/\.local$/i, '')
  return /^[A-Za-z0-9-]{1,63}$/.test(name) ? `${name}.local` : undefined
}

/** Tailscale's range, which is also the one carriers use behind their own routers. */
export function isTailnet(address: string): boolean {
  return isIPv4(address) && inRange(address, '100.64.0.0', 10)
}

export function isPrivateLan(address: string): boolean {
  return (
    isIPv4(address) &&
    (inRange(address, '10.0.0.0', 8) ||
      inRange(address, '172.16.0.0', 12) ||
      inRange(address, '192.168.0.0', 16))
  )
}

/** A mobile modem can hold an address of that range too; Tailscale's stands alone (/32). */
function isTailscale(name: string, entry: NetworkInterfaceInfo): boolean {
  return (
    isTailnet(entry.address) && (entry.netmask === '255.255.255.255' || /^tailscale/i.test(name))
  )
}

/**
 * Networks between this computer and machines that only exist inside it: nobody else is there.
 * In the exact letters: Linux' veth is not Windows' vEthernet.
 */
const INSIDE =
  /^(VirtualBox|VMware|vmnet|vboxnet|docker|br-[\da-f]{12}$|veth|virbr|podman|cni|flannel|lxcbr|lxdbr|vEthernet \((WSL|Default Switch|DockerNAT|nat\)))/
/** Mostly such a network too, but it can be this computer's own line, lent to them or shared. */
const MAYBE_INSIDE = /^(vEthernet|br-|bridge1\d\d)/i

/**
 * The local network first, then the tailnet, and what may only exist in here last. What surely
 * does is left out: with the Wi-Fi off it would pass for a network others can be on.
 */
export function reachableAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = os.networkInterfaces(),
): ReachableAddress[] {
  const lan: ReachableAddress[] = []
  const tailnet: ReachableAddress[] = []
  const inside: ReachableAddress[] = []
  const seen = new Set<string>()
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== 'IPv4' || seen.has(entry.address)) continue
      if (INSIDE.test(name)) continue
      seen.add(entry.address)
      if (isTailscale(name, entry)) tailnet.push({ host: entry.address, kind: 'tailscale' })
      else if (isPrivateLan(entry.address))
        (MAYBE_INSIDE.test(name) ? inside : lan).push({ host: entry.address, kind: 'lan' })
    }
  }
  return [...lan, ...tailnet, ...inside]
}
