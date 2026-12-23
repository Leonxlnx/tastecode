import { insideWorkspace } from '@harness/proc'
import type { ToolCallFields } from './protocol.js'

/**
 * The input keys an agent names the file of an edit under. grok 1.0.62 sends
 * `file_path` (fixtures/stream.jsonl in adapter-grok); the others are the keys
 * the Grok print adapter reads for the same purpose.
 */
const INPUT_PATH_KEYS = ['file_path', 'path', 'target_file'] as const

/** Every file a permission request's tool call names: locations, diffs and input paths. */
export function pathsOfToolCall(call: ToolCallFields): string[] {
  const paths: string[] = []
  for (const location of call.locations ?? []) {
    if (location.path) paths.push(location.path)
  }
  for (const part of call.content ?? []) {
    if (part.type === 'diff' && part.path) paths.push(part.path)
  }
  const input = call.rawInput
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    for (const key of INPUT_PATH_KEYS) {
      const value = input[key]
      if (typeof value === 'string' && value) paths.push(value)
    }
  }
  return paths
}

/** Whether a tool call names at least one file and every file it names is inside the workspace. */
export function touchesOnlyWorkspace(call: ToolCallFields, workspacePath: string): boolean {
  const paths = pathsOfToolCall(call)
  return paths.length > 0 && paths.every((filePath) => insideWorkspace(filePath, workspacePath))
}
