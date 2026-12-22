import { z } from 'zod'

/**
 * Texts the user keeps under a name, to put into the message box again. They
 * belong to the app, not to a provider's CLI, so they work with every agent.
 */
export const SavedPromptSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  text: z.string().trim().min(1).max(20_000),
})
export type SavedPrompt = z.infer<typeof SavedPromptSchema>
