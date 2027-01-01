import { z } from 'zod'

/** The longest sentence that is kept, in characters. */
export const MEMORY_TEXT_MAX = 300
/** How many are kept for every project, and how many for each one: agents are told all of them. */
export const MEMORIES_MAX = 20

/**
 * One sentence the person wants to hold from now on, for every agent ("No em dashes."). It
 * belongs to the app, not to a provider: agents get it with the person's next message.
 */
export const MemorySchema = z.object({
  /** Never given twice: the line in the chat and the agents name a sentence by it. */
  id: z.number().int().positive(),
  text: z
    .string()
    .trim()
    .min(1)
    .max(MEMORY_TEXT_MAX)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'One line, please.'),
  /** The folder of the project it holds for. Absent: every project. */
  projectPath: z.string().min(1).optional(),
  /** The chat it was said in. Absent: typed into the list, or that chat is gone. */
  threadId: z.string().optional(),
  createdAt: z.number(),
  changedAt: z.number(),
})
export type Memory = z.infer<typeof MemorySchema>

export const MemoriesSchema = z.object({
  /** Off: nothing is told to an agent and nothing new is kept. What is there stays. */
  on: z.boolean(),
  memories: z.array(
    MemorySchema.extend({
      /** The folder of its project is not there any more. */
      folderGone: z.literal(true).optional(),
    }),
  ),
})
export type Memories = z.infer<typeof MemoriesSchema>

/** What a line in the chat says was kept, as it was then. */
export const RememberedSchema = MemorySchema.pick({ id: true, text: true, projectPath: true })
export type Remembered = z.infer<typeof RememberedSchema>
