import { createHash } from 'node:crypto'
import { z } from 'zod'
import {
  FleetConfigureSchema,
  FleetHostSchema,
  FleetJobSchema,
  FleetTargetSchema,
  type FleetJob,
  type FleetShare,
  type FleetTarget,
} from '@harness/contracts'
import type { DeviceSnapshot } from './device-snapshot.js'

const id = z.string().uuid()
const version = z.string().min(1).max(256)
export const Patch = z.string().max(7 * 1024 * 1024)
export const WireRequest = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('catalog') }),
  // Only a dedicated CLI worker can handle these. Project identifiers are
  // opaque to the desktop. A request can never choose a path on the worker.
  FleetConfigureSchema.extend({ op: z.literal('configure') }).strict(),
  z.strictObject({ op: z.literal('unconfigure'), target: id, version }),
  z.strictObject({ op: z.literal('source'), target: id, version }),
  z.strictObject({
    op: z.literal('submit'),
    id,
    target: id,
    version,
    prompt: z.string().max(16000),
    expires: z.number().int(),
    snapshot: z.strictObject({
      base: version,
      id: version,
      files: z.array(z.string().max(4096)).max(500),
      patch: Patch,
      bytes: z.number().int().nonnegative(),
    }),
  }),
  z.strictObject({ op: z.literal('status'), id }),
  z.strictObject({ op: z.literal('stop'), id }),
  z.strictObject({ op: z.literal('patch'), id }),
])
export type WireRequest = z.infer<typeof WireRequest>
export const Catalog = z.object({
  platform: z.string().max(80),
  targets: z.array(FleetTargetSchema).max(100),
  host: FleetHostSchema.optional(),
})
export const HostCommit = z.object({
  base: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  id: version,
})
export const Receipt = z.object({
  state: FleetJobSchema.shape.state,
  output: FleetJobSchema.shape.output,
  error: FleetJobSchema.shape.error,
  exitCode: FleetJobSchema.shape.exitCode,
  hasPatch: z.boolean().optional(),
  snapshotId: version,
})

export function receipt(job: FleetJob) {
  const { state, output, error, exitCode, hasPatch, snapshotId } = job
  return { state, output, error, exitCode, hasPatch, snapshotId }
}

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function targetFor(share: FleetShare, project: string): FleetTarget {
  const { id, name, recipe, minutes, autoApprove } = share
  // Only a human-friendly description travels. Paths and locally configured arguments stay here.
  const detail =
    recipe.kind === 'check'
      ? (recipe.executable.split(/[\\/]/).at(-1) ?? 'Check')
      : [recipe.provider, recipe.model, recipe.effort].filter(Boolean).join(' · ')
  return {
    id,
    name,
    kind: recipe.kind,
    project: project.trim().slice(0, 90) || 'Project',
    minutes,
    autoApprove,
    version: digest(share),
    detail: detail.slice(0, 400),
  }
}

export function checkTransfer(snapshot: DeviceSnapshot) {
  if (
    snapshot.patch.length > 7 * 1024 * 1024 ||
    Buffer.byteLength(JSON.stringify(snapshot)) > 7.5 * 1024 * 1024
  )
    throw new Error(
      'These changes are too large to send. Choose fewer files or make a shared commit.',
    )
}
