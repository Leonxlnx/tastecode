import type { SessionDiff } from '@harness/contracts'
import type { AreaAction } from '../bridge/areas'

export function field(a: AreaAction, name: string, empty = false) {
  const value = a[name]
  if (typeof value !== 'string' || (!empty && !value.trim())) throw Error('Missing ' + name + '.')
  return value
}

export function selected(a: AreaAction) {
  if (
    !Array.isArray(a.files) ||
    !a.files.every((path): path is string => typeof path === 'string' && !!path)
  )
    throw Error('Check the file selection.')
  return a.files
}

// Always call commitFiles, even for Select All. A new path must never enter a commit.
export function pathsFor(diff: SessionDiff, selection: string[]) {
  const chosen = new Set(selection)
  const paths = new Set<string>()
  for (const file of diff.files) {
    if (!chosen.delete(file.path)) continue
    paths.add(file.path)
    if (file.previousPath) paths.add(file.previousPath)
  }
  if (chosen.size || !paths.size) throw Error('Check the file selection.')
  if (paths.size > 5000) throw Error('Select at most 5,000 files.')
  return [...paths]
}
