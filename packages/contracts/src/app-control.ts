import { z } from 'zod'
import {
  ThemeIdSchema,
  ThemeLookSchema,
  ThemeProblemSchema,
  ThemeSelectionSchema,
} from './themes.js'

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
  /** A "-" at a line's start in the chat box turns into a bullet. */
  z.object({ key: z.literal('bulletLists'), value: z.boolean() }),
  /**
   * The phrases over New chat's box, all of them, with commas between; empty: the app's own. The
   * window says no to what doesn't fit there.
   */
  z.object({ key: z.literal('homeWords'), value: z.string().max(300) }),
])
export type AppSettingChange = z.infer<typeof AppSettingChangeSchema>
export type AppSettingKey = AppSettingChange['key']

/** Every key `app_change` takes, in the order `app_read` lists them. */
export const APP_SETTING_KEYS = AppSettingChangeSchema.options.map(
  (option) => option.shape.key.value,
) as readonly AppSettingKey[]

const SettingValueSchema = z.union([z.string().max(300), z.boolean()])

/**
 * The settings `app_read` shows. Notifications and what sending does while an agent works are
 * read only: an injected prompt in a chat that does not ask could otherwise silence every
 * "needs you" notice or make the person's next message stop a running turn.
 */
export const APP_READABLE_KEYS = [
  'theme',
  'bulletLists',
  'homeWords',
  'notifications',
  'whileWorking',
] as const
export type AppReadableKey = (typeof APP_READABLE_KEYS)[number]

/**
 * One setting as `app_read` shows it: its value now, the values it takes (none for one that is
 * written), and whether app_change may set it.
 */
export const AppSettingStateSchema = z.object({
  key: z.enum(APP_READABLE_KEYS),
  changeable: z.boolean(),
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
  /** The themes chosen for dark and light, and the look on screen. */
  themes: ThemeSelectionSchema.extend({ shown: ThemeLookSchema }).optional(),
})
export type AppWindowState = z.infer<typeof AppWindowStateSchema>

/** The most characters of a ping: what a notification shows of it. */
export const PING_MAX = 160

/**
 * Why an agent pings its person (`ping_user`): something they wait for is `ready`, or the agent
 * `needs` them to go on.
 */
export const PingWhySchema = z.enum(['ready', 'needs'])
export type PingWhy = z.infer<typeof PingWhySchema>

/**
 * What became of a ping. It reached the person: `shown` by the system, or in the `window`, which
 * is in front on another chat. Not on the screen yet: `listed`, the system keeps notifications
 * back (Do not disturb) and has it in its list; `waiting`, it comes up once no agent uses the
 * computer. `sent`: to a system that doesn't say. Not sent: the person is `watching` this chat,
 * has notifications `off` or this chat `muted`, the system has them `blocked`, or it `failed`.
 */
export const PingOutcomeSchema = z.enum([
  'shown',
  'window',
  'listed',
  'waiting',
  'sent',
  'watching',
  'off',
  'muted',
  'blocked',
  'failed',
])
export type PingOutcome = z.infer<typeof PingOutcomeSchema>

const commandBase = { commandId: z.string().uuid(), threadId: z.string().min(1) }

/** Sent to one window: read its state, change one setting, use a theme, or ping its person. */
export const AppCommandSchema = z.discriminatedUnion('action', [
  z.object({ ...commandBase, action: z.literal('read') }),
  z.object({ ...commandBase, action: z.literal('change'), change: AppSettingChangeSchema }),
  /**
   * Use a theme for the looks it has (or only `look`). `show`: when the look on screen is none of
   * them, the app turns to one that is, so what was asked for can be seen.
   */
  z.object({
    ...commandBase,
    action: z.literal('theme'),
    theme: ThemeIdSchema,
    look: ThemeLookSchema.optional(),
    show: z.boolean(),
  }),
  z.object({
    ...commandBase,
    action: z.literal('ping'),
    text: z.string().min(1).max(PING_MAX),
    why: PingWhySchema,
  }),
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
    /**
     * A theme was used: what was chosen before it (for Undo) and after it, and what only a window
     * can find wrong with it (its program does not build, a font is not installed).
     */
    used: z
      .object({
        before: ThemeSelectionSchema,
        after: ThemeSelectionSchema,
        problems: z.array(ThemeProblemSchema).max(20).optional(),
      })
      .optional(),
    /** A ping: what became of it. */
    ping: PingOutcomeSchema.optional(),
  }),
  z.object({ commandId: z.string().uuid(), ok: z.literal(false), error: z.string().max(500) }),
])
export type AppResult = z.infer<typeof AppResultSchema>
