/**
 * What a run of steps did, said in one line over it. Plain words and no React: the phone app says
 * the same of the same steps and imports this (apps/mobile/src/view/steps.ts).
 */
import type { ChatItem, ChatToolKind } from '@yolren/contracts'
import { isPoll } from '../engine/chat/known-tools'
import { TOOL } from '../engine/chat/words'
import { gistOf } from './step-gist'
import { grouped } from './words'

type Tool = Extract<ChatItem, { kind: 'tool' }>

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${grouped(n)} ${n === 1 ? one : many}`

const times = (n: number) => (n === 1 ? 'once' : `${grouped(n)} times`)

/** What a stretch of steps did, in one line: "Read 3 files, ran 5 commands, 1 failed". A command that
    only reads, searches or lists files counts as that: it is what the person would call it. What
    failed on the way is said and no more; what ended the turn has a line of its own.
    `among`: others of the same run are still at work, so these are said as those that ended. */
export function summary(all: Tool[], among = false) {
  // One that was not allowed did nothing: it is no command that ran and no file that was edited.
  const tools = all.filter((tool) => tool.state !== 'denied')
  const refused = all.length - tools.length
  const looks = new Map(
    tools.flatMap((tool) =>
      tool.tool === 'run' && tool.detail ? [[tool, gistOf(tool.detail)] as const] : [],
    ),
  )
  const kindOf = (tool: Tool) => looks.get(tool)?.does ?? tool.tool
  // A file read in five pieces is one file.
  const read = new Set(
    tools.flatMap((tool) =>
      kindOf(tool) === 'read'
        ? (looks.get(tool)?.files ?? [tool.file?.path ?? tool.detail ?? tool.id])
        : [],
    ),
  ).size
  // A new file is written, not edited; the agent's own plan file is its plan, not a tool.
  const made = (tool: Tool) => tool.file?.created === true
  const plan = (tool: Tool) => tool.name === 'plan_file'
  const n = (kind: ChatToolKind | 'list') =>
    tools.filter((tool) => kindOf(tool) === kind && !made(tool) && !plan(tool)).length
  const wrote = tools.filter((tool) => tool.tool === 'edit' && made(tool)).length
  const titled = (title: string) => (tool: Tool) => tool.tool === 'other' && tool.title === title
  const asks = titled(TOOL.question)
  // One that went out: only its answer says so (apps/server/src/pings.ts).
  const pings = (tool: Tool) =>
    titled(TOOL.ping)(tool) &&
    tool.state === 'done' &&
    !!tool.output &&
    !tool.output.startsWith('Not sent')
  const others = tools.filter(
    (tool) => tool.tool === 'other' && !plan(tool) && !isPoll(tool) && !asks(tool) && !pings(tool),
  ).length
  const asked = tools.filter(asks).length
  // A file edited in five steps is one edited file.
  const edited = new Set(
    tools
      .filter((tool) => tool.tool === 'edit' && !made(tool) && !plan(tool))
      .map((tool) => tool.file?.path ?? tool.detail ?? tool.id),
  ).size
  // A script that starts subagents of its own is one step, and not one subagent.
  const agents = tools.filter((tool) => tool.tool === 'agent')
  const flows = agents.filter((tool) => tool.name === 'Workflow')
  const lone = agents.filter((tool) => tool.name !== 'Workflow')
  // Folded away, one that failed would be seen only by opening the run.
  const began = (some: Tool[], one: string) => {
    const failed = some.filter((tool) => tool.state === 'failed').length
    return (
      some.length &&
      `${among ? 'finished' : 'started'} ${plural(some.length, one)}${failed ? ` (${failed} failed)` : ''}`
    )
  }
  // "files" once, with the first number: "Read 3 files, edited 2".
  let named = false
  const files = (count: number) => {
    const words = named ? grouped(count) : plural(count, 'file')
    named = true
    return words
  }
  // A subagent that failed is said with the subagents.
  const failed = tools.filter((tool) => tool.state === 'failed' && tool.tool !== 'agent').length
  const parts = [
    read && `read ${files(read)}`,
    wrote && `wrote ${files(wrote)}`,
    edited && `edited ${files(edited)}`,
    n('search') && `searched ${times(n('search'))}`,
    n('list') && `listed files${n('list') > 1 ? ` ${times(n('list'))}` : ''}`,
    n('run') && `ran ${plural(n('run'), 'command')}`,
    n('web') && `went online ${times(n('web'))}`,
    began(lone, 'subagent'),
    began(flows, 'workflow'),
    tools.some(plan) && 'wrote the plan',
    tools.some(pings) && 'pinged you',
    asked && `asked you ${asked === 1 ? 'a question' : plural(asked, 'question')}`,
    // A look at work under way is no work: it is said only of steps that are nothing else.
    others && `used ${plural(others, 'other tool')}`,
    refused && `${plural(refused, 'step')} not allowed`,
  ].filter(Boolean) as string[]
  if (parts.length === 0 && tools.length > 0) parts.push('waited for running work')
  if (failed) parts.push(`${grouped(failed)} failed`)
  const words = parts.join(', ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}
