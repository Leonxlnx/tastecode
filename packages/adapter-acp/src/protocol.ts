import { z } from 'zod'
import { AcpTurnTokenUsageSchema } from './usage.js'

/**
 * The Agent Client Protocol, as agents actually speak it.
 *
 * These decoders follow captured frames from `gemini --experimental-acp`.
 * Optional fields keep independent ACP implementations interoperable while
 * every frame is still decoded before it reaches the adapter.
 */

export const PROTOCOL_VERSION = 1

/**
 * ACP types many optional fields as `T | null`, and a null means the same as
 * an absent field. Decode it as absent; rejecting it would drop the whole frame.
 */
function nullish<T extends z.ZodType>(schema: T) {
  return schema
    .nullish()
    .transform((value) => value ?? undefined)
    .optional()
}

export const ContentBlockSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  data: z.string().optional(),
  mimeType: nullish(z.string()),
  uri: nullish(z.string()),
})

export const InitializeResultSchema = z.object({
  protocolVersion: z.number().optional(),
  agentInfo: z.object({ name: z.string().optional(), version: z.string().optional() }).optional(),
  agentCapabilities: z
    .object({
      loadSession: z.boolean().optional(),
      /** MCP transports beyond stdio the agent accepts in session/new; absent means stdio only. */
      mcpCapabilities: z
        .object({ http: z.boolean().optional(), sse: z.boolean().optional() })
        .optional(),
      promptCapabilities: z
        .object({
          image: z.boolean().optional(),
          audio: z.boolean().optional(),
          embeddedContext: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
  authMethods: z
    .array(
      z.object({
        id: z.string().optional(),
        name: z.string().optional(),
        description: z.string().nullable().optional(),
      }),
    )
    .optional(),
})

const ConfigOptionValueSchema = z.object({
  value: z.string().optional(),
  name: z.string().optional(),
  description: z.string().nullable().optional(),
})

export const SessionConfigOptionSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  /** `model` marks the select that picks the session's model (Devin, Mistral Vibe). */
  category: z.string().nullable().optional(),
  type: z.string().optional(),
  currentValue: z.union([z.string(), z.boolean()]).optional(),
  /** A select lists its values flat, or in named groups that each hold some. */
  options: z
    .array(
      ConfigOptionValueSchema.extend({
        group: z.string().optional(),
        options: z.array(ConfigOptionValueSchema).optional(),
      }),
    )
    .optional(),
})

export const NewSessionResultSchema = z.object({
  sessionId: z.string().optional(),
  modes: z
    .object({
      currentModeId: z.string().optional(),
      availableModes: z
        .array(z.object({ id: z.string().optional(), name: z.string().optional() }))
        .optional(),
    })
    .nullable()
    .optional(),
  configOptions: z.array(SessionConfigOptionSchema).nullable().optional(),
  /** The draft model list some agents still send beside the config options. */
  models: z
    .object({
      currentModelId: z.string().optional(),
      availableModels: z
        .array(
          z.object({
            modelId: z.string().optional(),
            name: z.string().optional(),
            description: z.string().nullable().optional(),
          }),
        )
        .optional(),
    })
    .nullable()
    .optional(),
})

export const StopReasonSchema = z.enum([
  'end_turn',
  'max_tokens',
  'max_turn_requests',
  'refusal',
  'cancelled',
])

export const PromptResultSchema = z.object({
  stopReason: StopReasonSchema.optional(),
  usage: AcpTurnTokenUsageSchema.nullable().optional(),
})

export const ToolKindSchema = z.enum([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
])

export const ToolCallStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'failed'])

export const ToolCallContentSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('content'), content: ContentBlockSchema.optional() }),
  z.object({
    type: z.literal('diff'),
    path: z.string().optional(),
    oldText: z.string().nullable().optional(),
    newText: z.string().optional(),
  }),
  z.object({ type: z.literal('terminal'), terminalId: z.string().optional() }),
])

const ToolCallFields = {
  toolCallId: z.string().optional(),
  title: nullish(z.string()),
  kind: nullish(ToolKindSchema),
  status: nullish(ToolCallStatusSchema),
  content: nullish(z.array(ToolCallContentSchema)),
  locations: nullish(z.array(z.object({ path: z.string().optional(), line: nullish(z.number()) }))),
  rawInput: z.json().optional(),
  rawOutput: z.json().optional(),
}

export const ToolCallFieldsSchema = z.object(ToolCallFields)

export const SessionUpdateSchema = z.object({
  ...ToolCallFields,
  sessionUpdate: z.string().optional(),
  content: nullish(z.union([ContentBlockSchema, z.array(ToolCallContentSchema)])),
  entries: z
    .array(
      z.object({
        content: z.string().optional(),
        status: z.string().optional(),
        priority: z.string().optional(),
      }),
    )
    .optional(),
  /** Read entry by entry in commands.ts, so one malformed command drops only itself. */
  availableCommands: z.array(z.unknown()).optional(),
  currentModeId: z.string().optional(),
  used: z.number().optional(),
  size: z.number().optional(),
  cost: z
    .object({ amount: z.number().optional(), currency: z.string().optional() })
    .nullable()
    .optional(),
})

export const SessionNotificationSchema = z.object({
  sessionId: z.string().optional(),
  update: SessionUpdateSchema.optional(),
})

export const PermissionOptionKindSchema = z.enum([
  'allow_once',
  'allow_always',
  'reject_once',
  'reject_always',
])

export const RequestPermissionParamsSchema = z.object({
  sessionId: z.string().optional(),
  toolCall: ToolCallFieldsSchema.optional(),
  options: z
    .array(
      z.object({
        optionId: z.string().optional(),
        name: z.string().optional(),
        kind: PermissionOptionKindSchema.optional(),
      }),
    )
    .optional(),
})

export type ContentBlock = z.infer<typeof ContentBlockSchema>
export type InitializeResult = z.infer<typeof InitializeResultSchema>
export type NewSessionResult = z.infer<typeof NewSessionResultSchema>
export type SessionConfigOption = z.infer<typeof SessionConfigOptionSchema>
export type StopReason = z.infer<typeof StopReasonSchema>
export type PromptResult = z.infer<typeof PromptResultSchema>
export type ToolKind = z.infer<typeof ToolKindSchema>
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>
export type ToolCallContent = z.infer<typeof ToolCallContentSchema>
export type ToolCallFields = z.infer<typeof ToolCallFieldsSchema>
export type SessionUpdate = z.infer<typeof SessionUpdateSchema>
export type SessionNotification = z.infer<typeof SessionNotificationSchema>
export type PermissionOptionKind = z.infer<typeof PermissionOptionKindSchema>
export type RequestPermissionParams = z.infer<typeof RequestPermissionParamsSchema>
