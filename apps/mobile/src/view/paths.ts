// Compare Windows separators alike, but keep the spelling in the displayed suffix.
export function relative(path: string, root: string | null): string {
  if (!root) return path
  const plain = (value: string) => value.replace(/^\/private(?=\/(?:tmp|var)(?:\/|$))/, '')
  const target = plain(path)
  const windows = /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(root)
  const key = (value: string) => (windows ? value.replaceAll('\\', '/').toLowerCase() : value)
  const base = key(plain(root)).replace(/\/+$/, '')
  const file = key(target)
  if (file === base) return '.'
  return file.startsWith(base + '/') ? target.slice(base.length + 1) : path
}
