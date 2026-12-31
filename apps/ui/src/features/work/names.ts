/** `general-purpose` is "General purpose"; a name with capitals of its own keeps them. */
export function plainName(name: string): string {
  const words = name.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}
