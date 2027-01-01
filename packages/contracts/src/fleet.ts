import { z } from 'zod'
import { ProviderIdSchema } from './ids.js'

const id = z.string().min(1).max(256)
const title = z.string().trim().min(1).max(90)
const path = z.string().min(1).max(4096)
const files = z.array(path).max(500)
const timeout = z.number().int().min(1).max(180)
const prompt = z.string().trim().max(16000)
const role = z.enum(['check', 'agent'])
export const FleetRecipeSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('check'),
    executable: path,
    args: z.array(z.string().max(2048)).max(64),
  }),
  z.object({
    kind: z.literal('agent'),
    provider: ProviderIdSchema,
    model: id.optional(),
    effort: id.optional(),
    agent: id.optional(),
    connectionId: id.optional(),
  }),
])
export type FleetRecipe = z.infer<typeof FleetRecipeSchema>
export const FleetShareSchema = z.object({
  id,
  name: title,
  projectPath: path,
  peerId: id,
  recipe: FleetRecipeSchema,
  minutes: timeout,
  autoApprove: z.boolean(),
})
export type FleetShare = z.infer<typeof FleetShareSchema>
export const FleetTargetSchema = z.object({
  id,
  name: title,
  project: title,
  projectId: id.optional(),
  kind: role,
  minutes: timeout,
  autoApprove: z.boolean(),
  version: id,
  detail: z.string().max(400),
})
export type FleetTarget = z.infer<typeof FleetTargetSchema>
/** Available only when the worker was started with explicit permission for remote control. */
export const FleetHostSchema = z.object({
  projects: z.array(z.object({ id, name: title })).max(32),
  providers: z.array(z.object({ id: ProviderIdSchema, name: title })).max(64),
})
export type FleetHost = z.infer<typeof FleetHostSchema>
export const FleetConfigureSchema = z.object({
  projectId: id,
  name: title,
  minutes: timeout,
  recipe: FleetRecipeSchema,
})
export const FleetStepSchema = z.object({
  peerId: id,
  targetId: id,
  version: id,
  prompt: prompt.optional(),
  parallel: z.boolean().optional(),
  ask: z.boolean().optional(),
})
export type FleetStep = z.infer<typeof FleetStepSchema>
export const FleetPlanSchema = z.object({
  name: title,
  projectPath: path,
  steps: z.array(FleetStepSchema).min(1).max(12),
})
export type FleetPlan = z.infer<typeof FleetPlanSchema>
export const FleetWorkflowSchema = FleetPlanSchema.extend({
  id,
  daily: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  lastDate: z.string().optional(),
  webhook: z.boolean().optional(),
})
export type FleetWorkflow = z.infer<typeof FleetWorkflowSchema>
export const FleetJobSchema = z.object({
  id,
  runId: id,
  name: title,
  peerId: id,
  peerName: title,
  projectPath: path,
  targetId: id,
  kind: role,
  detail: z.string().max(400),
  prompt: prompt.optional(),
  direction: z.enum(['incoming', 'outgoing']),
  state: z.enum([
    'queued',
    'approval',
    'sending',
    'waiting',
    'running',
    'offline',
    'stopping',
    'passed',
    'failed',
    'cancelled',
    'unknown',
  ]),
  base: id,
  snapshotId: id,
  files,
  bytes: z.number(),
  createdAt: z.number(),
  updatedAt: z.number(),
  startedAt: z.number().optional(),
  output: z.string().max(32768),
  error: z.string().max(1000).optional(),
  exitCode: z.number().optional(),
  hasPatch: z.boolean().optional(),
  threadId: id.optional(),
  step: z.number().int(),
  stale: z.boolean().optional(),
  hostProjectId: id.optional(),
})
export type FleetJob = z.infer<typeof FleetJobSchema>
export const FleetStateSchema = z.object({
  name: title,
  enabled: z.boolean(),
  address: z.string(),
  port: z.number(),
  addresses: z.array(z.string()),
  /** Reached at every private address this device has, whichever come and go. */
  auto: z.boolean().optional(),
  error: z.string().optional(),
  peers: z.array(
    z.object({
      id,
      name: title,
      direction: z.enum(['incoming', 'outgoing']),
      /** When it was linked, or linked again with a new code: a known device keeps its id then. */
      linkedAt: z.number().optional(),
      online: z.boolean(),
      lastSeen: z.number().optional(),
      targets: z.array(FleetTargetSchema),
      host: FleetHostSchema.optional(),
      platform: z.string().optional(),
      error: z.string().optional(),
    }),
  ),
  projects: z.array(z.object({ path, name: z.string() })),
  shares: z.array(FleetShareSchema),
  jobs: z.array(FleetJobSchema),
  workflows: z.array(FleetWorkflowSchema),
})
export type FleetState = z.infer<typeof FleetStateSchema>
export const FleetActionSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('listen'),
    address: id,
    port: z.number().int().min(0).max(65535),
    /** Every private address this device has, instead of only `address`. */
    auto: z.boolean().optional(),
  }),
  z.object({ op: z.literal('disable') }),
  z.object({
    op: z.literal('invite'),
    /** The code already shown, with the addresses of now. Without it every invite is a new code. */
    again: z.boolean().optional(),
  }),
  z.object({ op: z.literal('cancelInvite') }),
  z.object({ op: z.literal('pair'), code: z.string().trim().min(1).max(4096) }),
  z.object({ op: z.literal('forget'), peerId: id }),
  z.object({ op: z.literal('refresh') }),
  FleetConfigureSchema.extend({ op: z.literal('configure'), peerId: id }),
  z.object({ op: z.literal('unconfigure'), peerId: id, targetId: id, version: id }),
  z.object({
    op: z.literal('startHost'),
    peerId: id,
    targetId: id,
    version: id,
    requestId: id,
    prompt: prompt.optional(),
  }),
  z.object({ op: z.literal('share'), share: FleetShareSchema.omit({ id: true }) }),
  z.object({ op: z.literal('unshare'), id }),
  z.object({ op: z.literal('scan'), projectPath: path }),
  z.object({
    op: z.literal('start'),
    requestId: id,
    plan: FleetPlanSchema,
    files,
    base: id,
    threadId: id.optional(),
  }),
  z.object({
    op: z.literal('save'),
    id: id.optional(),
    plan: FleetPlanSchema,
    daily: FleetWorkflowSchema.shape.daily,
  }),
  z.object({ op: z.literal('remove'), id }),
  z.object({ op: z.literal('decide'), id, allow: z.boolean() }),
  z.object({ op: z.literal('stop'), runId: id }),
  z.object({ op: z.literal('saveRun'), runId: id }),
  z.object({ op: z.literal('webhook'), id, enabled: z.boolean() }),
  z.object({ op: z.literal('retry'), runId: id, requestId: id }),
  z.object({ op: z.literal('patch'), id }),
  z.object({ op: z.literal('verify'), runId: id }),
])
export type FleetAction = z.infer<typeof FleetActionSchema>
export const FleetAnswerSchema = z.object({
  state: FleetStateSchema,
  code: z.string().optional(),
  url: z.string().optional(),
  runId: id.optional(),
  scan: z.object({ base: id, tracked: files, untracked: files, excluded: files }).optional(),
  patch: z
    .string()
    .max(12 * 1024 * 1024)
    .optional(),
})
export type FleetAnswer = z.infer<typeof FleetAnswerSchema>
