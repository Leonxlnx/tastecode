/** `general-purpose` is "General purpose"; a name with capitals of its own keeps them. */
export function plainName(name: string): string {
  const words = name.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The longest a sort is written: after it stands which model it is. */
const SORT_MAX = 32

/** A sort of agent (`feature-dev:code-reviewer`), without the plugin it comes from. */
export function sortName(type: string): string {
  const name = plainName(type.split(':').findLast((part) => part.trim()) ?? type)
  return name.length > SORT_MAX ? `${name.slice(0, SORT_MAX - 1).trimEnd()}…` : name
}

/** A tool's own name for people: `mcp__github__list_issues` is "List issues". Any other line is
    none. */
export function toolName(line: string): string | undefined {
  const tool = /^mcp__.+?__([\w-]+)$/.exec(line)?.[1]
  return tool && plainName(tool)
}
