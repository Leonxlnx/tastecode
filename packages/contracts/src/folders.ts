import { z } from 'zod'

/** The longest name of a folder, in characters. */
export const FOLDER_NAME_MAX = 60
/** How many folders there can be, all levels together. */
export const FOLDERS_MAX = 200
/** How deep they go: a folder in a folder in a folder in a folder. */
export const FOLDER_DEPTH_MAX = 4

export const FolderIdSchema = z.string().min(1).max(64)

/**
 * A folder the person made in the sidebar to keep projects together. It belongs to the app:
 * nothing moves on disk, and no agent works in it.
 */
export const ProjectFolderSchema = z.object({
  id: FolderIdSchema,
  name: z
    .string()
    .trim()
    .min(1)
    .max(FOLDER_NAME_MAX)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'One line, please.'),
  /** The folder it is in. Absent: the top of the list. */
  parentId: FolderIdSchema.optional(),
  /** What it wears, by the client's own names. */
  icon: z.string().min(1).max(64).optional(),
  color: z.string().min(1).max(64).optional(),
  createdAt: z.number(),
})
export type ProjectFolder = z.infer<typeof ProjectFolderSchema>

export const ProjectFoldersSchema = z.object({
  /** Those of one parent in the order they are shown. */
  folders: z.array(ProjectFolderSchema),
  /** The projects that are in a folder, each once. The others are at the top of the list. */
  places: z.array(z.object({ projectPath: z.string().min(1), folderId: FolderIdSchema })),
})
export type ProjectFolders = z.infer<typeof ProjectFoldersSchema>
