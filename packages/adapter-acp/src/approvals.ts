import type { ApprovalDecision } from '@harness/contracts'
import type { PermissionOptionKind, RequestPermissionParams, ToolCallFields } from './protocol.js'
import { pathsOfToolCall } from './workspace-paths.js'

/**
 * Choosing which option to send back when the user answers a permission
 * request.
 *
 * This is the highest-consequence mapping in the adapter: it converts a human
 * "no" into a wire value, and getting it wrong authorises something nobody
 * agreed to. It is a pure function so it can be tested directly, and it never
 * crosses from allow to reject or back.
 */

export type PermissionOption = NonNullable<RequestPermissionParams['options']>[number]

const DECISION_TO_KIND = {
  approve: 'allow_once',
  'approve-session': 'allow_always',
  deny: 'reject_once',
  abort: 'reject_once',
} satisfies Record<ApprovalDecision, PermissionOptionKind>

export function optionFor(
  options: readonly PermissionOption[],
  decision: ApprovalDecision,
): string | undefined {
  const wanted = DECISION_TO_KIND[decision]

  const exact = options.find((option) => option.kind === wanted)
  if (exact?.optionId) return exact.optionId

  // A session grant may be narrowed to one use, never the other way round.
  if (decision === 'approve-session') {
    return options.find((option) => option.kind === 'allow_once' && option.optionId)?.optionId
  }
  return undefined
}

/**
 * What a permission request asks for, never empty. An edit is asked by the files it names:
 * its title is often only the tool's name ("write"). Everything else is asked by its title,
 * which is how the agent itself says it, else by the command or files the call names, else
 * by the call's input.
 */
export function askedFor(call: ToolCallFields): string {
  const title = call.title?.trim()
  const files = [...new Set(pathsOfToolCall(call))].join(', ')
  if (call.kind === 'edit' && files) return files
  if (title) return title
  const input = call.rawInput
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const command = input['command']
    if (typeof command === 'string' && command.trim()) return command.trim()
  }
  if (files) return files
  const said = input && typeof input === 'object' ? JSON.stringify(input) : ''
  return [call.kind ?? 'tool', ...(said && said !== '{}' ? [said] : [])].join(' ')
}
