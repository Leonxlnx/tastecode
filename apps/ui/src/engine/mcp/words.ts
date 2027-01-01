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

const SAID: [RegExp, (at: string, command: boolean) => string | undefined][] = [
  [
    /ENOENT|program not found|no such file|not recognized|command not found|cannot find the (file|path)/i,
    (at, command) =>
      command
        ? `The command ${at} isn’t on this computer. Install it, or remove the connection and add it with the command’s full path.`
        : undefined,
  ],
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

/** Why a server didn't start: what it means first, then what was reported, for whoever can do
    something with it. */
export function failedWords(
  reported: string,
  transport: McpTransport | undefined,
  at = '',
): string {
  const said = reported.trim()
  const command = transport?.type !== 'http'
  const plain = transport
    ? SAID.flatMap(([like, words]) => (like.test(said) ? (words(at, command) ?? []) : []))[0]
    : undefined
  if (!plain) return said
  return `${plain} It said: ${said}`
}
