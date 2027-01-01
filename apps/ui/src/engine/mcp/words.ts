/**
 * What is typed or reported about an MCP server, read for the person: the id a name becomes, the
 * address something typed is, and why one didn't start, in plain words.
 */
import type { McpTransport } from '../core/dev-mcp'

/** The id a server is added under. Every agent takes letters, digits, `-` and `_`, and a few
    nothing else, so "Google Drive" is `google-drive`. One with none of those is left to the
    agent to take or refuse. */
export function idFor(name: string): string {
  const plain = name.trim().replace(/\s+/g, '-')
  const id = plain
    .replace(/[^\w-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-|-$/g, '')
  if (!id) return plain
  return id === name.trim() ? id : id.toLowerCase()
}

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(\/|$)/i
/** A host, then a port or a path: a file ("server.py") has neither. */
const HOST = /^([\w-]+\.)+[a-z]{2,}(:\d+(\/\S*)?|\/\S*)$/i

/** What was typed as an address, with what it was left without; undefined: it is a command. */
export function addressIn(typed: string): string | undefined {
  const text = typed.trim()
  if (/^https?:\/\//i.test(text)) return text
  if (/\s/.test(text)) return undefined
  if (LOCAL.test(text)) return `http://${text}`
  return HOST.test(text) ? `https://${text}` : undefined
}

/** What a server is, in the same word wherever it is listed (Settings, the chat box's `$`). */
export const IS_OFF = 'Off'
export const HAS_FAILED = 'Failed'
export const NOT_SIGNED_IN = 'Not signed in'
export const SIGN_IN_FAILED = 'Sign-in failed'

/** What starting a command that isn't there says, whoever tried: Node, Rust, Windows, Go, Bun. */
const NOT_STARTED =
  /\bspawn .+ ENOENT|program not found|\(os error 2\)|cannot find the (file|path) specified|executable (file )?not found/i
/** The same words said of some file: only with the command's name next to them is it meant. */
const NOT_THERE = /no such file or directory|not recognized|not found/i

/** Whether the command itself is missing. One that started may miss a file of its own ("ENOENT:
    no such file or directory, open '.env'"), and installing it again would not help. */
function isMissing(said: string, command: string): boolean {
  if (NOT_STARTED.test(said)) return true
  const last = (path: string) => path.split(/[\\/]/).at(-1)!
  const name = last(command)
  return said
    .split('\n')
    .some(
      (line) =>
        NOT_THERE.test(line) &&
        line.split(/[\s"'`‘’“”]+/).some((word) => last(word.replace(/[:;,.]+$/, '')) === name),
    )
}

const SAID: [RegExp, (at: string, command: boolean) => string | undefined][] = [
  [
    /ENOTFOUND|getaddrinfo|\bdns\b/i,
    (at, command) =>
      command ? undefined : `There is nothing at ${at}. Check the address and your connection.`,
  ],
  [
    /ECONNREFUSED|connection refused|fetch failed|error sending request|ECONNRESET/i,
    (at, command) =>
      command
        ? undefined
        : `${at} doesn’t answer. Check that it is running and the address is right.`,
  ],
  [/timed? ?out|timeout|deadline/i, (at) => `${at} took too long to answer.`],
  [
    /\b(401|403)\b|unauthori[sz]ed|forbidden/i,
    (at, command) => (command ? undefined : `${at} didn’t let it in.`),
  ],
  [/\b404\b/, (at, command) => (command ? undefined : `${at} has no MCP server at this address.`)],
  [
    /connection closed|exited|broken pipe|EPIPE|handshak/i,
    (at) => `${at} ended before it answered.`,
  ],
]

/** A report that is no more than the system's own name for what the sentence before it says:
    after it, it only said the same again, in words for programmers. */
const SAYS_NO_MORE =
  /^(?:.*: )?(?:spawn .+ ENOENT|program not found|getaddrinfo (?:ENOTFOUND|EAI_AGAIN) \S+|connect ECONNREFUSED \S+|fetch failed)$/i

/** Why a server didn't start: what it means first, then what was reported, for whoever can do
    something with it. */
export function failedWords(
  reported: string,
  transport: McpTransport | undefined,
  at = '',
): string {
  const said = reported.trim()
  const command = transport?.type !== 'http'
  const plain =
    transport && transport.type !== 'http' && isMissing(said, transport.command)
      ? `The command ${at} isn’t on this computer. Install it, or remove the connection and add it with the command’s full path.`
      : transport
        ? SAID.flatMap(([like, words]) => (like.test(said) ? (words(at, command) ?? []) : []))[0]
        : undefined
  if (!plain) return said
  if (SAYS_NO_MORE.test(said)) return plain
  return `${plain} It said: ${said}`
}
