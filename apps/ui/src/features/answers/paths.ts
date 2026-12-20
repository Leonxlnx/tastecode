/**
 * A file's path on disk, for a message's attachment (chat/outgoing.ts). A file picked or
 * dropped in the desktop app has one; a file handed back after a refused send is made again
 * in the page and has none of its own, so its path is remembered here (drafts.ts).
 */
const kept = new WeakMap<File, string>()

export function keepPath(file: File, path: string) {
  kept.set(file, path)
}

export const pathOf = (file: File): string | undefined =>
  kept.get(file) ?? (window.yolren?.pathForFile(file) || undefined)
