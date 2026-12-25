import type { FleetState } from '@harness/contracts'

type Peer = FleetState['peers'][number]

export const studio: Peer = {
  id: 'p1',
  name: 'Studio',
  direction: 'outgoing',
  online: true,
  targets: [
    {
      id: 't1',
      name: 'Unit tests',
      project: 'shop',
      kind: 'check',
      minutes: 10,
      autoApprove: true,
      version: 'v1',
      detail: 'pnpm test',
    },
    {
      id: 't2',
      name: 'Review',
      project: 'shop',
      kind: 'agent',
      minutes: 30,
      autoApprove: false,
      version: 'v1',
      detail: 'Codex',
    },
  ],
}

/** Sends work here: nothing can be sent to it. */
export const laptop: Peer = {
  ...studio,
  id: 'p2',
  name: 'Laptop',
  direction: 'incoming',
}

export const fleet = (extra: Partial<FleetState> = {}): FleetState => ({
  name: 'Desk',
  enabled: false,
  address: '127.0.0.1',
  port: 4319,
  addresses: [],
  peers: [studio, laptop],
  projects: [
    { path: '/w/api', name: 'api' },
    { path: '/w/shop', name: 'shop' },
  ],
  shares: [],
  jobs: [],
  workflows: [],
  ...extra,
})

export const BASE = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334'
