import { z } from 'zod'

/**
 * What a chat's agent may read about the app and the few look and comfort
 * settings it may change when the person asks (the agent tools `app_read` and
 * `app_change`). The list is closed on purpose: never the mode or anything
 * about approvals and permissions, computer use, accounts or signing in,
 * connections, MCP servers or skills, anything that spends money, updates, or
 * another chat. A key that is not here cannot be sent.
 */
export const AppSettingChangeSchema = z.discriminatedUnion('key', [
  /** Appearance: follow the system, or light or dark. */
  z.object({ key: z.literal('theme'), value: z.enum(['system', 'light', 'dark']) }),
  /** When a notification says a chat stopped: every chat, only when one needs the person, off. */
  z.object({ key: z.literal('notifications'), value: z.enum(['all', 'needs-you', 'off']) }),
  /** A "-" at a line's start in the chat box turns into a bullet. */
  z.object({ key: z.literal('bulletLists'), value: z.boolean() }),
  /** What a message sent while the agent works does: wait for the turn's end, or send now. */
  z.object({ key: z.literal('whileWorking'), value: z.enum(['queue', 'now']) }),
])
export type AppSettingChange = z.infer<typeof AppSettingChangeSchema>
export type AppSettingKey = AppSettingChange['key']

/** Every key `app_change` takes, in the order `app_read` lists them. */
export const APP_SETTING_KEYS = AppSettingChangeSchema.options.map(
  (option) => option.shape.key.value,
) as readonly AppSettingKey[]

const SettingValueSchema = z.union([z.string().max(40), z.boolean()])

/** One setting as `app_read` shows it: its value now and every value it may take. */
export const AppSettingStateSchema = z.object({
  key: z.enum(APP_SETTING_KEYS as [AppSettingKey, ...AppSettingKey[]]),
  value: SettingValueSchema,
  allowed: z.array(SettingValueSchema).max(8),
})
export type AppSettingState = z.infer<typeof AppSettingStateSchema>

/** What the window answers to a read: its settings, and what it shows of the calling chat. */
export const AppWindowStateSchema = z.object({
  settings: z.array(AppSettingStateSchema).max(16),
  /** The page in front ("chat", "settings", "waiting" ...); short words, never content. */
  page: z.string().max(40),
  /** Whether the calling chat is the one on screen. */
  chatShown: z.boolean(),
  /** The side panel open beside the chat ("changes", "files", "browser" ...), when one is. */
  panel: z.string().max(40).optional(),
})
export type AppWindowState = z.infer<typeof AppWindowStateSchema>

const commandBase = { commandId: z.string().uuid(), threadId: z.string().min(1) }

/** Sent to one window: read its state, or change one setting. */
export const AppCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...commandBase, action: z.literal('read') }),
  z.object({ ...commandBase, action: z.literal('change'), change: AppSettingChangeSchema }),
])
export type AppCommand = z.infer<typeof AppCommandSchema>

/** The window's answer to one `app.command`; a refusal or failure is `ok: false`. */
export const AppResultSchema = z.discriminatedUnion('ok', [
  z.object({
    commandId: z.string().uuid(),
    ok: z.literal(true),
    state: AppWindowStateSchema.optional(),
    /** A change: the value before it (for Undo) and after it. */
    changed: z
      .object({
        key: z.enum(APP_SETTING_KEYS as [AppSettingKey, ...AppSettingKey[]]),
        before: SettingValueSchema,
        after: SettingValueSchema,
      })
      .optional(),
  }),
  z.object({ commandId: z.string().uuid(), ok: z.literal(false), error: z.string().max(500) }),
])
export type AppResult = z.infer<typeof AppResultSchema>
