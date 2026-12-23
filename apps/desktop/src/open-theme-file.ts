import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { projectFilePath } from './project-file-path.js'

/**
 * "Open file" for a theme: its file, or a wallpaper program beside it, with whatever program the
 * person edits such files with. What may open is decided here, never in the window: a plain `.json`,
 * `.glsl` or `.frag` file in the app's own themes folder, one folder deep at most. Where no program
 * is set for it, it is shown in its folder instead.
 */
export async function openThemeFile(
  value: unknown,
  themes: string,
  shell: { openPath(file: string): Promise<string>; showItemInFolder(file: string): void },
): Promise<'' | 'shown'> {
  const parts = typeof value === 'string' ? value.split('/') : []
  if (
    parts.length < 1 ||
    parts.length > 2 ||
    parts.some((part) => part === '' || part.startsWith('.') || /[\\:*?"<>|\0]/.test(part)) ||
    !/\.(?:json|glsl|frag)$/i.test(parts.at(-1)!)
  )
    throw new Error('That is not a file of a theme')
  const file = await projectFilePath(path.join(themes, ...parts), themes)
  // `projectFilePath` has followed every link; what is opened is a file and nothing else.
  if (!(await lstat(file)).isFile()) throw new Error('That is not a file of a theme')
  if (!(await shell.openPath(file))) return ''
  shell.showItemInFolder(file)
  return 'shown'
}
