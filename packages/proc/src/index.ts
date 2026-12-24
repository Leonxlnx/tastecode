import { parseJsonValue, type JsonRpcValue } from './jsonrpc.js'
import { LineBuffer } from './frames.js'
export { LineBuffer, MAX_PROTOCOL_FRAME_BYTES, ProtocolFrameError, readSseData } from './frames.js'

export { applyDesktopPath, desktopPath } from './desktop-path.js'
export type { DesktopPathOptions } from './desktop-path.js'
export { insideWorkspace } from './inside-workspace.js'
export {
  disableOwnedProcessTracking,
  enableOwnedProcessTracking,
  holdsProcessGroup,
  killTree,
  ownedProcessesDirectory,
  reapOrphanedProcesses,
  reapOrphanedProcessesSync,
  spawnOwned,
} from './kill.js'
export type {
  LiveProcessInfo,
  OwnedProcessRecord,
  ReapOrphansOptions,
  ReapOrphansResult,
  TrackedProcessEntry,
} from './kill.js'
export {
  argumentPromptLimit,
  commandEnvironment,
  commandVersion,
  invalidateCommandCache,
  isInstalled,
  locateCommand,
  locateCommandSync,
  nativeShimTarget,
  runCli,
  setCommandEnvironment,
  spawnCli,
} from './cli.js'

export {
  JsonRpcError,
  parseJsonValue,
  JsonRpcValueSchema,
  StdioJsonRpc,
  type JsonRpcId,
  type JsonRpcRequestOptions,
  type JsonRpcResultParser,
  type JsonRpcValue,
  type ParsedJsonRpcRequestOptions,
  type ServerRequestHandler,
  type StdioJsonRpcProcess,
} from './jsonrpc.js'

/**
 * Read newline-delimited JSON from a stream.
 *
 * Chunks split mid-line constantly, so the partial tail has to survive between
 * reads — parsing per chunk instead of per line is the bug every one of these
 * starts with.
 *
 * `onError` also receives whatever `onValue` throws. That is the consumer's
 * failure, not a broken stream, so the lines after it are still read.
 */
export function readNdjson(
  stream: NodeJS.ReadableStream,
  onValue: (value: JsonRpcValue) => void,
  onUnparsable?: (line: string) => void,
  options: { maxFrameBytes?: number; onError?: (error: Error) => void } = {},
): void {
  const buffer = new LineBuffer(options.maxFrameBytes)
  let failed = false
  const onLine = (raw: string) => {
    const line = raw.trim()
    if (line === '') return
    let value: JsonRpcValue
    try {
      value = parseJsonValue(line)
    } catch {
      onUnparsable?.(line)
      return
    }
    try {
      onValue(value)
    } catch (error) {
      options.onError?.(error instanceof Error ? error : new Error(String(error)))
    }
  }
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    if (failed) return
    try {
      buffer.write(chunk, onLine)
    } catch (error) {
      failed = true
      buffer.clear()
      const failure = error instanceof Error ? error : new Error('Provider stream failed')
      if (options.onError) options.onError(failure)
      else onUnparsable?.(failure.message)
    }
  })
  stream.on('end', () => {
    if (!failed) buffer.end(onLine)
  })
}
