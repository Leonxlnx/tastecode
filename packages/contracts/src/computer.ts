import { z } from 'zod'

/**
 * Computer use: TasteCode's own agent tools that let a chat's agent see this
 * computer's screen and work its mouse and keyboard (screenshot, click, type,
 * key, scroll). It is off until the user turns it on, and even then a chat asks
 * the user before its first action in each turn, unless the user allowed it for
 * the whole chat ("Always"). These schemas are what a window shows
 * and changes about it; the tools themselves are served to agents over MCP.
 */

/** A chat whose agent controls the computer right now. */
export const ComputerUseControlSchema = z.object({
  threadId: z.string().min(1),
  /** When this chat's control began (ms since the epoch). */
  since: z.number().int().nonnegative(),
})
export type ComputerUseControl = z.infer<typeof ComputerUseControlSchema>

export const ComputerUseStatusSchema = z.object({
  /**
   * This server can drive the screen on its platform. False: the tools are
   * never offered and the setting is hidden.
   */
  available: z.boolean(),
  /** The user turned computer use on. Persisted; off until the user turns it on. */
  enabled: z.boolean(),
  /**
   * Chats that control the computer: the user allowed it and the chat's turn has
   * acted on the screen. A chat leaves the list when its turn ends or is stopped.
   */
  controlling: z.array(ComputerUseControlSchema),
})
export type ComputerUseStatus = z.infer<typeof ComputerUseStatusSchema>
