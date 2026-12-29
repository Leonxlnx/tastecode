import type { ParamsOf, SubagentSettings } from '@harness/contracts'
import { approvalFor, pick, records, required, type Fields, type Selection } from './schedules'

export function hiddenKeys(keys: string[], changes: string[], shown: boolean) {
  const hidden = new Set(keys)
  for (const key of changes) {
    if (shown) hidden.delete(key)
    else hidden.add(key)
  }
  return [...hidden]
}

export function helpers(
  current: SubagentSettings,
  field: string,
  on: boolean,
): ParamsOf<'subagents.updateSettings'> {
  const next = { ...current, otherProviders: current.otherProviders ?? false }
  switch (field) {
    case 'accounts':
      return { ...next, accounts: on ? 'spread' : 'same' }
    case 'otherProviders':
      return { ...next, otherProviders: on }
    case 'continueAfterRestart':
      return { ...next, continueAfterRestart: on }
    default:
      throw new Error('Unknown sub-agent setting.')
  }
}

export function startRuns(
  input: Fields,
  choices: Map<string, Selection>,
): ParamsOf<'runGroups.start'> {
  const approval = approvalFor(input)
  const runs = records(input.runs)
  if (runs.length < 1 || runs.length > 8) throw new Error('Choose between 1 and 8 runs.')
  return {
    projectPath: required(input, 'projectPath', 'project'),
    prompt: required(input, 'prompt').trim(),
    sourceThreadId: required(input, 'threadId', 'chat'),
    approval,
    runs: runs.map((run) => pick(choices, required(run, 'choice', 'model'), approval)),
  }
}

export function keepRun(input: Fields): ParamsOf<'runGroups.keep'> {
  const groupId = required(input, 'groupId')
  const threadId = required(input, 'threadId')
  if (!input.folder) throw new Error('Refresh the runs to check the destination.')
  return {
    groupId,
    threadId,
    into: {
      folder: required(input, 'folder'),
      ...(input.branch !== undefined ? { branch: required(input, 'branch') } : {}),
    },
  }
}
