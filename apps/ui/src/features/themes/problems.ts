import type { Theme, ThemeProblem } from '@harness/contracts'

/** A reason as part of a sentence: its first letter small, without the example and its full stop. */
const inside = (reason: string) =>
  reason
    .replace(/^It (?=is|has|needs|leads)/, 'it ')
    .replace(/, such as (?:"[^"]*"(?: or )?)+(?=\.)/, '')
    .replace(/"([^"]*)"/g, '“$1”')
    .replace(/\.$/, '')

/**
 * What is wrong with a theme's files, as one sentence that says where; nothing for a colour that was
 * only moved until it reads. `short` is for where its name stands above it, `file` where to look.
 */
export function problemSentence(
  theme: Pick<Theme, 'name'>,
  problems: readonly ThemeProblem[],
): { text: string; short: string; file: string } | undefined {
  const wrong = problems.filter((one) => one.kind === 'error')
  const first = wrong[0]
  if (!first) return undefined
  const { file, key } = first
  let place = key ? `${key} in ${file}` : file
  let reason = inside(first.reason)
  // The reader of JSON says the line in its own words, at the end.
  const json =
    /^it is not valid JSON: (.*?)(?: in JSON)?(?: at position \d+)?(?: \(line (\d+) column \d+\))?$/s.exec(
      reason,
    )
  if (json) {
    if (json[2]) place = `line ${json[2]} of ${file}`
    // Without a line its words quote the file or speak of its input: said in ours.
    reason = json[2]
      ? json[1]!.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())
      : /\bend of\b/.test(json[1]!)
        ? 'it is not finished'
        : 'a word or a sign is in the wrong place'
  } else if (key?.startsWith('line ')) place = `${key} of ${file}`
  const more = wrong.length - 1
  const said = `${reason} (${place}).${more > 0 ? ` And ${more} more.` : ''}`
  return {
    text: `“${theme.name}” ${json ? 'cannot be read' : 'has a mistake'}: ${said}`,
    short: `${said[0]!.toUpperCase()}${said.slice(1)}`,
    file,
  }
}
