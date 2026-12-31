/**
 * The words of a step's one line in the chat: what it did, and to what.
 *
 * A command is said by what it is for where the agent told so ("Run the login tests"), one that
 * only looks by what it looks at, any other by its first useful words (step-gist.ts). Everything
 * else is its verb and its object. The whole of it is one press away, in the opened step.
 */
import { gistOf } from './step-gist'
import type { Tool } from './items'

export type StepWords = {
  /** "Read", "Run", or the agent's own words for all of it. */
  verb: string
  /** What the verb is about, where the step's own row has not worked it out itself. */
  object?: string
  /** `object` is a piece of a command, not words. */
  code?: boolean
}

const LOOKS = { read: 'Read', search: 'Search', list: 'List files' } as const

/** A command's words for its line; undefined for any other step, and for a command that has not
    come yet. */
export function commandLine(item: Pick<Tool, 'tool' | 'detail' | 'about'>): StepWords | undefined {
  if (item.tool !== 'run') return undefined
  if (item.about) return { verb: item.about }
  if (!item.detail) return undefined
  const { does, object } = gistOf(item.detail)
  if (does === 'run') return { verb: 'Run', object, code: true }
  return { verb: LOOKS[does], object }
}
