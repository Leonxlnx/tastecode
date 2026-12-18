/**
 * What an account's row says after a CLI sign-in ended without signing in: the CLI's last line,
 * when that line is a sentence for a person. A line that is a tool's raw reading (JSON, such as
 * `{"loggedIn":false,…}`) or nothing at all says nothing here, so the row shows the sentence it
 * shows for any signed-out account, once the sign-in is read again.
 */
export function signInFailureLine(line: string): string | undefined {
  const text = line.trim()
  if (!text) return undefined
  if (/^[[{]/.test(text)) return undefined
  return text
}
