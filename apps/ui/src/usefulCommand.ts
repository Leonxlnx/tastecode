/**
 * What a command does, for a line with little room: what the shell was told, without the shell's
 * own path and switches, and without what only sets the scene (going to a folder, a variable, the
 * console's encoding). The whole command stays in the row that opens, and in its hint.
 */
import { shortPaths } from './chat/step-text'

/** A shell that is told a command: `bash -lc "…"`, `C:\Program Files\…\pwsh.exe -NoProfile
    -Command …`, `cmd /d /s /c …`. Its path may have spaces with no quotes around it. */
const TOLD =
  /^(?:&\s*)?["']?(?:(?:[a-z]:[\\/]|\/)(?:(?!\.exe\b)[^"'\n;|])*?[\\/]|[^\s"']*[\\/])?(?:pwsh|powershell|cmd|bash|zsh|sh|dash|fish)(?:\.exe)?["']?(?:\s+(?:--?(?!c(?:ommand)?\s)[\w-]+(?:\s+(?!-)[\w.]+)?|\/(?!c\s)[a-z](?::\w+)?))*?\s+(?:-[a-z]*c|-command|\/c)\s+(\S[\s\S]*)$/i

/** What stands before the command itself: `cd app &&`, `$env:CI = '1';`, `set -e;`. */
const SCENE =
  /^(?:(?:cd|pushd|set-location|sl|chcp|export|set|source|\.)\s[^;&|\n]*|\$(?:env:\w+|outputencoding|erroractionpreference|progresspreference)\s*=\s*(?:"[^"]*"|'[^']*'|[^;&|\n]*)|\[console\]::\w+\s*=\s*[^;&|\n]*)\s*(?:;|&&|\n)\s*(?=\S)/i

/** A line longer than this has its paths by their ends. */
const LONG = 64

function told(command: string): string {
  const inner = TOLD.exec(command)?.[1]?.trim()
  if (!inner) return command
  const quote = inner[0]!
  if (quote !== '"' && quote !== "'") return inner
  const end = inner.lastIndexOf(quote)
  const words = inner.slice(1, end > 0 ? end : undefined).trim()
  return words.replaceAll(`\\${quote}`, quote) || command
}

export function usefulCommand(command: string): string {
  let line = command.trim()
  // A shell may have been told to start another.
  for (let n = 0; n < 3; n++) {
    const next = told(line)
    if (next === line) break
    line = next
  }
  for (let n = 0; n < 12; n++) {
    const next = line.replace(SCENE, '')
    if (next === line) break
    line = next
  }
  return line.length > LONG ? shortPaths(line) : line
}
