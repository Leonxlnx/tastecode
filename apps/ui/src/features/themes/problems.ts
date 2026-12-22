import type { Theme, ThemeProblem } from '@harness/contracts'

const small = (reason: string) => reason.replace(/^It (?=is|has|needs|leads)/, 'it ')

/**
 * What is wrong with a theme's files, as one sentence that says where; nothing for a colour that was
 * only moved until it reads. `file` is where to look, beside the theme's own.
 */
export function problemSentence(
  theme: Pick<Theme, 'name'>,
  problems: readonly ThemeProblem[],
): { text: string; file: string } | undefined {
  const wrong = problems.filter((one) => one.kind === 'error')
  const first = wrong[0]
  if (!first) return undefined
  const { file, key } = first
  let place = key ? `${key} in ${file}` : file
  let reason = small(first.reason)
  // The reader of JSON says the line in its own words, at the end.
  const json =
    /^it is not valid JSON: (.*?)(?: in JSON)?(?: at position \d+)?(?: \(line (\d+) column \d+\))?$/s.exec(
      reason,
    )
  if (json) {
    if (json[2]) place = `line ${json[2]} of ${file}`
    reason = `${json[1]!.replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}.`
  } else if (key?.startsWith('line ')) place = `${key} of ${file}`
  const more = wrong.length - 1
  return {
    text: `“${theme.name}”, ${place}: ${reason}${more > 0 ? ` And ${more} more.` : ''}`,
    file,
  }
}
