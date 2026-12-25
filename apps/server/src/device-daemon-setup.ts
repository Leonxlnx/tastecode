import { existsSync } from 'node:fs'
import path from 'node:path'
import { PRODUCT_NAME } from '@harness/contracts'
import { z } from 'zod'
import { acquireDataLease } from './data-lease.js'
import { DatabaseSync } from './sqlite.js'

/** Its text is for the terminal, and never names a path, a computer or a project. */
export class DeviceHostError extends Error {}

const LinksSchema = z.object({
  enabled: z.boolean(),
  peers: z.array(z.object({ id: z.string(), direction: z.string() })),
})
const SharesSchema = z.array(z.object({ peerId: z.string(), autoApprove: z.boolean() }))

/**
 * What the app saved for its devices in this folder, or why nothing could be hosted with it. Must
 * run before the server starts: that would create whatever is missing, and hold the data lease.
 */
export function readDeviceSetup(folder: string) {
  const database = path.join(folder, 'tastecode.db')
  const devices = path.join(folder, 'fleet.sqlite')
  if (!existsSync(database) || !existsSync(devices))
    throw new DeviceHostError(
      `This data folder has no devices yet. Set them up in ${PRODUCT_NAME} first, under Settings > Devices.`,
    )
  const release = lease(database)
  try {
    const { links, shares } = read(devices)
    if (!links?.enabled)
      throw new DeviceHostError(
        `Hosting is off. Turn it on in ${PRODUCT_NAME} first, under Settings > Devices.`,
      )
    const incoming = new Set(
      links.peers.filter(({ direction }) => direction === 'incoming').map(({ id }) => id),
    )
    if (incoming.size === 0)
      throw new DeviceHostError(
        `No device is linked to this one. Invite it in ${PRODUCT_NAME} first, under Settings > Devices.`,
      )
    const shared = shares.filter(({ peerId }) => incoming.has(peerId))
    const needApproval = shared.filter(({ autoApprove }) => !autoApprove).length
    if (shared.length === needApproval)
      throw new DeviceHostError(
        `Nothing shared from here may start by itself, and nobody can allow it while ${PRODUCT_NAME} is closed. Change that under Settings > Devices.`,
      )
    return { needApproval }
  } finally {
    release()
  }
}

function lease(database: string): () => void {
  try {
    return acquireDataLease(database)
  } catch (error) {
    // Errors of the system carry a code and may name paths. What is left says who has the folder.
    if (error instanceof Error && !('code' in error)) throw new DeviceHostError(error.message)
    throw error
  }
}

function read(file: string) {
  const db = new DatabaseSync(file)
  try {
    const saved = (key: string): unknown => {
      const value = db.prepare('SELECT value FROM settings WHERE key=?').get(key)?.['value']
      return value === undefined ? undefined : JSON.parse(String(value))
    }
    return {
      links: LinksSchema.optional().parse(saved('links')),
      shares: SharesSchema.parse(saved('shares') ?? []),
    }
  } catch {
    throw new DeviceHostError(
      `The devices saved here could not be read. Check them in ${PRODUCT_NAME}, under Settings > Devices.`,
    )
  } finally {
    db.close()
  }
}
