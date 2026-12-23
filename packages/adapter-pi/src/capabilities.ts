import type { Capabilities } from '@harness/contracts'

export const PI_CAPABILITIES: Capabilities = {
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: true,
  approvals: false,
  // Pi has no permission question in its protocol: it runs every tool in every mode.
  askFirst: false,
  images: false,
}
