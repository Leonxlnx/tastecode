/**
 * A theme's file in the person's own editor. The desktop opens it with the program its kind has
 * (apps/desktop/src/open-theme-file.ts decides what may open); where there is no such way, the
 * app's own Files shows it.
 */
import type { Theme } from '@harness/contracts'
import { shellBridge } from '../../shell'
import { openFile } from '../links/open'
import { themesView } from './store'

/** `file`: one of the files beside it, such as a program with a mistake. */
export async function openThemeFile(theme: Theme, file?: string): Promise<void> {
  if (!theme.path) return
  const folder = theme.path.split('/').slice(0, -1)
  const path = file && folder.length > 0 ? [...folder, file].join('/') : theme.path
  const open = shellBridge()?.openThemeFile
  if (open && (await open(path).catch(() => 'failed')) !== 'failed') return
  const root = themesView().state.folder
  if (root) await openFile({ root, path }, 'files')
}
