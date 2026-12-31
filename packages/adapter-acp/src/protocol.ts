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

/** Every entry this decoder knows; one of another shape does not take the others with it. */
function known<T extends z.ZodType>(schema: T) {
  return z.array(z.unknown()).transform((entries) =>
    entries.flatMap((entry): z.infer<T>[] => {
      const one = schema.safeParse(entry)
      return one.success ? [one.data] : []
    }),
  )
}

/** A capability said by an object, empty or not: `{}` is a yes, null and nothing a no. */
const Offered = z.unknown().transform((value) => typeof value === 'object' && value !== null)

export const ContentBlockSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
  data: z.string().optional(),
  mimeType: nullish(z.string()),
  uri: nullish(z.string()),
  /** Of a `resource_link`. */
  name: nullish(z.string()),
})

export const InitializeResultSchema = z.object({
  protocolVersion: z.number().optional(),
  agentInfo: nullish(z.object({ name: nullish(z.string()), version: nullish(z.string()) })),
  agentCapabilities: nullish(
    z.object({
      loadSession: nullish(z.boolean()),
      /** What it does with a session beside opening and loading it. */
      sessionCapabilities: nullish(
        z.object({
          resume: Offered.optional(),
          close: Offered.optional(),
          delete: Offered.optional(),
        }),
      ),
      /** `status`: it says whether it is signed in without a session (`auth/status`). */
      auth: nullish(z.object({ status: Offered.optional() })),
      /** MCP transports beyond stdio the agent accepts in session/new; absent means stdio only. */
      mcpCapabilities: nullish(z.object({ http: nullish(z.boolean()), sse: nullish(z.boolean()) })),
      promptCapabilities: nullish(
        z.object({
          image: nullish(z.boolean()),
          audio: nullish(z.boolean()),
          embeddedContext: nullish(z.boolean()),
        }),
      ),
      _meta: nullish(z.record(z.string(), z.unknown())),
    }),
  ),
  authMethods: nullish(
    known(
      z.object({
        id: z.string().optional(),
        name: z.string().optional(),
        description: z.string().nullable().optional(),
      }),
    ),
  ),
})

/** The answer to `auth/status`; a state it doesn't name yet counts as unknown. */
export const AuthStatusSchema = z.object({ state: z.string().optional() })

const ConfigOptionValueSchema = z.object({
  value: z.string().optional(),
  name: nullish(z.string()),
  description: z.string().nullable().optional(),
})

export const SessionConfigOptionSchema = z.object({
  id: z.string().optional(),
  name: nullish(z.string()),
  /** `model` marks the select that picks the session's model (Devin, Mistral Vibe). */
  category: z.string().nullable().optional(),
  type: nullish(z.string()),
  currentValue: nullish(z.union([z.string(), z.boolean()])),
  /** A select lists its values flat, or in named groups that each hold some. */
  options: nullish(
    known(
      ConfigOptionValueSchema.extend({
        group: nullish(z.string()),
        options: nullish(known(ConfigOptionValueSchema)),
      }),
    ),
  ),
})

export const NewSessionResultSchema = z.object({
  sessionId: z.string().optional(),
  modes: z
    .object({
      currentModeId: nullish(z.string()),
      availableModes: nullish(
        known(z.object({ id: z.string().optional(), name: nullish(z.string()) })),
      ),
    })
    .nullable()
    .optional(),
  configOptions: known(SessionConfigOptionSchema).nullable().optional(),
  /** The draft model list some agents still send beside the config options. */
  models: z
    .object({
      currentModelId: nullish(z.string()),
      availableModels: nullish(
        known(
          z.object({
            modelId: z.string().optional(),
            name: nullish(z.string()),
            description: z.string().nullable().optional(),
          }),
        ),
      ),
    })
    .nullable()
    .optional(),
})

export const SetConfigOptionResultSchema = NewSessionResultSchema.pick({ configOptions: true })

export const PromptResultSchema = z.object({
  /** `end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`, or a later one. */
  stopReason: nullish(z.string()),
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

/** A kind the protocol gained since is one more tool; refusing it would hide the step. */
const AnyToolKindSchema = z
  .string()
  .transform(
    (kind): z.infer<typeof ToolKindSchema> => ToolKindSchema.safeParse(kind).data ?? 'other',
  )

export const ToolCallStatusSchema = z.enum(['pending', 'in_progress', 'completed', 'failed'])

const STOPPED_STATUS = /^(?:cancell?ed|rejected|aborted|error)$/
/** An unknown state says nothing, except the ones whose name says that the call is over. */
const AnyToolCallStatusSchema = z.string().transform((status) => {
  const known = ToolCallStatusSchema.safeParse(status).data
  return known ?? (STOPPED_STATUS.test(status) ? ('failed' as const) : undefined)
})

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

const ToolCallContentsSchema = known(ToolCallContentSchema)

const ToolCallFields = {
  toolCallId: z.string().optional(),
  title: nullish(z.string()),
  kind: nullish(AnyToolKindSchema),
  status: nullish(AnyToolCallStatusSchema),
  content: nullish(ToolCallContentsSchema),
  locations: nullish(z.array(z.object({ path: z.string().optional(), line: nullish(z.number()) }))),
  rawInput: z.json().optional(),
  rawOutput: z.json().optional(),
  _meta: z.record(z.string(), z.unknown()).optional(),
}

export const ToolCallFieldsSchema = z.object(ToolCallFields)

export const SessionUpdateSchema = z.object({
  ...ToolCallFields,
  sessionUpdate: z.string().optional(),
  content: nullish(z.union([ContentBlockSchema, ToolCallContentsSchema])),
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
  /** Of a `config_option_update`: every option as it stands now. */
  configOptions: nullish(known(SessionConfigOptionSchema)),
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
  _meta: z.record(z.string(), z.unknown()).optional(),
})

/** The fields a text chunk must not carry for the decoder below to take it. */
const OTHER_UPDATE_KEYS = new Set(
  Object.keys(SessionUpdateSchema.shape).filter(
    (key) => key !== 'sessionUpdate' && key !== 'content' && key !== '_meta',
  ),
)
const OTHER_CONTENT_KEYS = new Set(
  Object.keys(ContentBlockSchema.shape).filter((key) => key !== 'type' && key !== 'text'),
)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * What SessionNotificationSchema returns for a streamed text chunk, without
 * the schema: an answer is hundreds of these a second, and each carries two of
 * the many fields the schema decodes. A frame with any other field the
 * schema knows, or a field of the wrong type, is declined and left to the
 * schema, so this has to be right only about the frames it takes.
 */
function decodeTextChunk(params: unknown): SessionNotification | undefined {
  if (!isRecord(params)) return undefined
  const { sessionId, update, _meta: paramsMeta } = params
  if (sessionId !== undefined && typeof sessionId !== 'string') return undefined
  if (paramsMeta !== undefined && !isRecord(paramsMeta)) return undefined
  if (!isRecord(update)) return undefined
  const { sessionUpdate, content, _meta: updateMeta } = update
  if (sessionUpdate !== 'agent_message_chunk' && sessionUpdate !== 'agent_thought_chunk') {
    return undefined
  }
  if (updateMeta !== undefined && !isRecord(updateMeta)) return undefined
  if (!isRecord(content)) return undefined
  const { type, text } = content
  if (typeof text !== 'string' || (type !== undefined && typeof type !== 'string')) return undefined
  for (const key in update) if (OTHER_UPDATE_KEYS.has(key)) return undefined
  for (const key in content) if (OTHER_CONTENT_KEYS.has(key)) return undefined
  const decoded: SessionUpdate = {
    content: type === undefined ? { text } : { type, text },
    sessionUpdate,
    ...(updateMeta !== undefined ? { _meta: updateMeta } : {}),
  }
  return {
    ...(sessionId !== undefined ? { sessionId } : {}),
    update: decoded,
    ...(paramsMeta !== undefined ? { _meta: paramsMeta } : {}),
  }
}

/** A `session/update` notification, or undefined when it is not one. */
export function decodeSessionNotification(params: unknown): SessionNotification | undefined {
  return decodeTextChunk(params) ?? SessionNotificationSchema.safeParse(params).data
}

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
        // An answer of a kind unknown here is never chosen: the others still can be.
        kind: PermissionOptionKindSchema.optional().catch(undefined),
      }),
    )
    .optional(),
})

export type ContentBlock = z.infer<typeof ContentBlockSchema>
export type InitializeResult = z.infer<typeof InitializeResultSchema>
export type NewSessionResult = z.infer<typeof NewSessionResultSchema>
export type SessionConfigOption = z.infer<typeof SessionConfigOptionSchema>
export type PromptResult = z.infer<typeof PromptResultSchema>
export type ToolKind = z.infer<typeof ToolKindSchema>
export type ToolCallStatus = z.infer<typeof ToolCallStatusSchema>
export type ToolCallContent = z.infer<typeof ToolCallContentSchema>
export type ToolCallFields = z.infer<typeof ToolCallFieldsSchema>
export type SessionUpdate = z.infer<typeof SessionUpdateSchema>
export type SessionNotification = z.infer<typeof SessionNotificationSchema>
export type PermissionOptionKind = z.infer<typeof PermissionOptionKindSchema>
export type RequestPermissionParams = z.infer<typeof RequestPermissionParamsSchema>
