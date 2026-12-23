import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export type HttpMcpBridgeTarget = {
  url: string
  headers?: Record<string, string> | undefined
}

export type HttpMcpBridgeLaunch = {
  command: string
  args: string[]
  env: Record<string, string>
}

/**
 * Self-contained stdio-to-HTTP MCP JSON-RPC bridge. Holds no URLs or secrets:
 * the parent passes them only through the child's environment under the prefix
 * named in `process.argv[2]`.
 *
 * A server that hands out a session id with its answer to `initialize` refuses
 * every later request without it, so the id and the agreed protocol version go
 * with each one. A stdio client never starts over by itself: when the server has
 * forgotten the session (404, for example after its restart), the bridge opens a
 * new one with the client's own `initialize` and sends the request once more. While
 * that fails (the server is still starting), the old id stays: the next request is
 * refused with it again and opens the session then.
 */
export const HTTP_MCP_BRIDGE_SCRIPT = [
  "import readline from 'node:readline'",
  'const prefix = process.argv[2]',
  'const url = prefix ? process.env[`${prefix}_URL`] : undefined',
  'const rawHeaders = prefix ? process.env[`${prefix}_HEADERS`] : undefined',
  'let extraHeaders = {}',
  'if (rawHeaders) {',
  '  try {',
  '    const parsed = JSON.parse(rawHeaders)',
  '    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) extraHeaders = parsed',
  '  } catch {}',
  '}',
  'if (!url) process.exit(1)',
  'const inflight = new Set()',
  'let closing = false',
  'let sessionId',
  'let protocolVersion',
  'let initialize',
  'let starting',
  'let reopening',
  'function send(value) {',
  '  if (closing) return',
  '  process.stdout.write(`${JSON.stringify(value)}\\n`)',
  '}',
  'function sendRaw(line) {',
  '  if (closing) return',
  '  const trimmed = line.trim()',
  '  if (trimmed) process.stdout.write(`${trimmed}\\n`)',
  '}',
  'function parseMessage(raw) {',
  '  try {',
  '    const parsed = JSON.parse(raw)',
  '    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed',
  '  } catch {}',
  '  return undefined',
  '}',
  'function post(body, signal, session = sessionId, version = protocolVersion) {',
  '  return fetch(url, {',
  '    method: "POST",',
  '    headers: {',
  '      ...extraHeaders,',
  '      "content-type": "application/json",',
  '      accept: "application/json, text/event-stream",',
  '      ...(session ? { "mcp-session-id": session } : {}),',
  '      ...(version ? { "mcp-protocol-version": version } : {}),',
  '    },',
  '    body,',
  '    signal,',
  '  })',
  '}',
  'async function openAgain(signal) {',
  '  const forgotten = sessionId',
  '  const response = await post(initialize, signal, "", "")',
  '  await response.body?.cancel()',
  '  if (!response.ok) return',
  '  const session = response.headers.get("mcp-session-id") || ""',
  '  const ready = await post(\'{"jsonrpc":"2.0","method":"notifications/initialized"}\', signal, session)',
  '  await ready.body?.cancel()',
  '  if (sessionId === forgotten) sessionId = session',
  '}',
  'async function forward(raw) {',
  '  const request = parseMessage(raw)',
  '  const id = request?.id',
  '  const opens = request?.method === "initialize"',
  '  let opened = () => {}',
  '  if (opens) {',
  '    initialize = raw',
  '    sessionId = undefined',
  '    protocolVersion = undefined',
  '    starting = new Promise((resolve) => (opened = resolve))',
  '  } else {',
  '    await starting',
  '    if (closing) return',
  '  }',
  '  function read(message) {',
  '    if (id === undefined || message?.id !== id) return false',
  '    if (!("result" in message || "error" in message)) return false',
  '    if (opens) {',
  '      protocolVersion = message.result?.protocolVersion',
  '      opened()',
  '    }',
  '    return true',
  '  }',
  '  let answered = false',
  '  const controller = new AbortController()',
  '  inflight.add(controller)',
  '  try {',
  '    const session = sessionId',
  '    let response = await post(raw, controller.signal)',
  '    if (opens) sessionId = response.headers.get("mcp-session-id") || undefined',
  '    if (response.status === 404 && session && initialize) {',
  '      await response.body?.cancel()',
  '      if (sessionId === session) {',
  '        reopening ??= openAgain(controller.signal)',
  '          .catch(() => {})',
  '          .finally(() => (reopening = undefined))',
  '        starting = reopening',
  '      }',
  '      await starting',
  '      response = await post(raw, controller.signal)',
  '    }',
  '    if (response.status === 202 || response.status === 204) return',
  '    if (!response.ok) {',
  '      if (id !== undefined) {',
  '        send({ jsonrpc: "2.0", id, error: { code: -32603, message: `HTTP ${response.status}` } })',
  '      }',
  '      return',
  '    }',
  '    const contentType = response.headers.get("content-type") || ""',
  '    if (contentType.includes("text/event-stream")) {',
  '      if (!response.body) return',
  '      const decoder = new TextDecoder()',
  '      let fragments = []',
  '      let data = []',
  '      function flush() {',
  '        const payload = data.join("\\n").trim()',
  '        data = []',
  '        if (!payload || payload === "[DONE]") return',
  '        sendRaw(payload)',
  '        if (!answered && id !== undefined) {',
  '          answered = read(parseMessage(payload))',
  '        }',
  '      }',
  '      function line(value) {',
  '        if (value.startsWith("data:")) data.push(value.slice(5).trimStart())',
  '        else if (value === "" && data.length) flush()',
  '      }',
  '      function consume(text) {',
  '        let start = 0',
  '        for (let end = text.indexOf("\\n"); end !== -1; end = text.indexOf("\\n", start)) {',
  '          let value = text.slice(start, end)',
  '          if (fragments.length) {',
  '            fragments.push(value)',
  '            value = fragments.join("")',
  '            fragments = []',
  '          }',
  '          line(value.endsWith("\\r") ? value.slice(0, -1) : value)',
  '          start = end + 1',
  '        }',
  '        if (start < text.length) fragments.push(text.slice(start))',
  '      }',
  '      for await (const chunk of response.body) consume(decoder.decode(chunk, { stream: true }))',
  '      consume(decoder.decode())',
  '      if (fragments.length) line(fragments.join(""))',
  '      if (data.length) flush()',
  '      return',
  '    }',
  '    const body = await response.text()',
  '    if (!body.trim()) return',
  '    try {',
  '      const parsed = JSON.parse(body)',
  '      read(parsed)',
  '      send(parsed)',
  '    } catch {',
  '      sendRaw(body)',
  '    }',
  '  } catch (error) {',
  '    if (closing || controller.signal.aborted || answered) return',
  '    if (id !== undefined) {',
  '      const message = error instanceof Error ? error.message : String(error)',
  '      send({ jsonrpc: "2.0", id, error: { code: -32603, message } })',
  '    }',
  '  } finally {',
  '    inflight.delete(controller)',
  '    opened()',
  '  }',
  '}',
  'const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })',
  'rl.on("line", (line) => {',
  '  const trimmed = line.trim()',
  '  if (!trimmed) return',
  '  void forward(trimmed)',
  '})',
  'rl.on("close", () => {',
  '  closing = true',
  '  for (const controller of inflight) controller.abort()',
  '  inflight.clear()',
  '})',
].join('\n')

let cachedScript: { directory: string; file: string } | undefined

/**
 * Materializes the bridge script once on real disk outside any `.asar` archive
 * so external CLIs and `process.execPath` can execute it on every OS.
 */
export function ensureHttpMcpBridgeScript(): string {
  if (cachedScript) {
    // A temp cleaner (macOS /var/folders, Windows Storage Sense) may have removed it
    // while the app kept running; write it again instead of launching a missing file.
    if (!existsSync(cachedScript.file)) writeBridgeScript(cachedScript)
    return cachedScript.file
  }
  const directory = mkdtempSync(path.join(os.tmpdir(), 'tastecode-mcp-bridge-'))
  cachedScript = { directory, file: path.join(directory, 'mcp-stdio-bridge.mjs') }
  writeBridgeScript(cachedScript)
  process.once('exit', () => {
    try {
      rmSync(directory, { recursive: true, force: true })
    } catch {
      // Best-effort temp cleanup on process exit.
    }
  })
  return cachedScript.file
}

function writeBridgeScript({ directory, file }: { directory: string; file: string }): void {
  mkdirSync(directory, { recursive: true })
  writeFileSync(file, `${HTTP_MCP_BRIDGE_SCRIPT}\n`, { encoding: 'utf8', mode: 0o600 })
}

let nextPrefixId = 0

/**
 * Builds a stdio launch that bridges one HTTP MCP endpoint using Node (or the
 * packaged Electron binary with `ELECTRON_RUN_AS_NODE=1`). Credentials travel
 * only in `env`, never on disk or in `args`.
 */
export function createHttpMcpBridgeLaunch(
  target: HttpMcpBridgeTarget,
  options: { envPrefix?: string } = {},
): HttpMcpBridgeLaunch {
  const prefix = options.envPrefix ?? `TASTECODE_MCP_BRIDGE_${++nextPrefixId}`
  const script = ensureHttpMcpBridgeScript()
  const headers = target.headers ?? {}
  return {
    command: process.execPath,
    args: [script, prefix],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      [`${prefix}_URL`]: target.url,
      ...(Object.keys(headers).length > 0
        ? { [`${prefix}_HEADERS`]: JSON.stringify(headers) }
        : {}),
    },
  }
}
