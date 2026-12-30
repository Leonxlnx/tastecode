import { z } from 'zod'

/**
 * The browser the user already uses, for their agents: ways to reach it that are not
 * TasteCode's own (an MCP server its maker ships, which runs on this computer). Each is off
 * until the user connects it. These schemas are what a window shows and changes about them;
 * the agents get the servers themselves with their next message.
 */
export const OwnBrowserWaySchema = z.object({
  /** Which way: `chrome`, `playwright`, `browse` or `aside`. A window leaves out one it doesn't know. */
  id: z.string().min(1),
  /** The user connected it. Persisted. */
  on: z.boolean(),
  /**
   * `checking`: its server is being started once, to see that it answers. `connected`: it
   * answered, and the browser's part is there. `needs`: something is still missing (`needs`).
   * `failed`: its server did not start (`error`).
   */
  state: z.enum(['off', 'checking', 'connected', 'needs', 'failed']),
  /**
   * What is missing: `node` (Node.js, which runs its server), `browser` (the browser itself),
   * `permission` (the browser is closed or does not let programs connect), `extension` (the
   * extension in the browser), `access` (the system keeps the browser's folder from this app)
   * or `program` (its maker's own program).
   */
  needs: z.enum(['node', 'browser', 'permission', 'extension', 'access', 'program']).optional(),
  error: z.string().optional(),
})
export type OwnBrowserWay = z.infer<typeof OwnBrowserWaySchema>

export const OwnBrowserStatusSchema = z.object({
  /** Empty where the user's browser is not on the server's computer: there is nothing to set. */
  ways: z.array(OwnBrowserWaySchema),
})
export type OwnBrowserStatus = z.infer<typeof OwnBrowserStatusSchema>
