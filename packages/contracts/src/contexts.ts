import { z } from 'zod'
import { FolderIdSchema } from './folders.js'

/** The longest context of one project or folder, in characters: agents are told all of it. */
export const CONTEXT_TEXT_MAX = 4000
/** How many files can be pinned to one. Agents are told where they are, not what they say. */
export const CONTEXT_FILES_MAX = 20

/** What a context is about: one project, or a folder and everything in it. */
export const ContextPlaceSchema = z.union([
  z.object({ projectPath: z.string().min(1) }).strict(),
  z.object({ folderId: FolderIdSchema }).strict(),
])
export type ContextPlace = z.infer<typeof ContextPlaceSchema>

/**
 * What an agent should know before it works somewhere: what this is, who it is for, where things
 * are. It belongs to the app, not to a provider: agents get it with the person's next message. A
 * project has its own and that of every folder it is in.
 */
export const ContextSchema = z.object({
  place: ContextPlaceSchema,
  text: z.string().trim().max(CONTEXT_TEXT_MAX),
  /** Files and folders an agent may want to read, as absolute paths, in the person's order. */
  files: z
    .array(
      z
        .string()
        .min(1)
        .max(4096)
        .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'No line breaks, please.'),
    )
    .max(CONTEXT_FILES_MAX),
  changedAt: z.number(),
})
export type Context = z.infer<typeof ContextSchema>

export const ContextsSchema = z.object({
  /** One for each place that has any; a place without one is not in the list. */
  contexts: z.array(ContextSchema),
})
export type Contexts = z.infer<typeof ContextsSchema>
