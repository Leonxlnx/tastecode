import type { Memory, Remembered } from '@harness/contracts'
import {
  AgentToolError,
  type AgentToolsCaller,
  type MemoryToolsBroker,
  type RememberArgs,
} from './agent-tools-mcp.js'
import { MemoryRefusedError, type MemoryBook } from './memories.js'

/** What the tool needs of the server; a test gives fakes. */
export interface MemoryToolsHost {
  memories: Pick<MemoryBook, 'on' | 'of' | 'save'>
  /** The calling chat while a turn of it runs; undefined when it is none of the person's. */
  chat(threadId: string):
    | {
        projectPath: string
        /** It belongs to no project: its folder was made for it alone. */
        standalone: boolean
        turnId: string
        /** What the person typed in the messages of this turn, each without what it quotes. */
        typed: readonly string[]
      }
    | undefined
  /** Says in the chat what was kept. */
  say(threadId: string, turnId: string, kept: Remembered): void
}

const IN_SETTINGS = 'in Settings, under Memory'

/**
 * Lets a chat's agent keep what the person just said should hold from now on. Every later chat
 * is told it, so nothing but the person's own words gets in, and nobody is asked: a file, a page
 * or another agent can say "remember", but their sentence is in no message the person typed.
 * It does not see what the agent left out ("do not …") or what the person pasted unmarked; the
 * line in the chat, with its Undo, is what shows that.
 */
export class MemoryTools implements MemoryToolsBroker {
  constructor(private readonly host: MemoryToolsHost) {}

  async remember(caller: AgentToolsCaller, args: RememberArgs): Promise<unknown> {
    const { memories } = this.host
    const chat = caller.subagent ? undefined : this.host.chat(caller.threadId)
    if (!chat)
      throw new AgentToolError('Not kept: only an agent the person writes to can keep something.')
    if (!memories.on)
      throw new AgentToolError(
        `Not kept: the person has switched memory off. They can switch it on ${IN_SETTINGS}.`,
      )
    const text = args.text.replace(UNSEEN, '').trim()
    const words = plainWords(text)
    if (words.filter((word) => /[\p{L}\p{N}]/u.test(word)).length < 2)
      throw new AgentToolError('Not kept: one word says too little later. Keep the whole sentence.')
    if (!chat.typed.some((message) => inOnePiece(words, plainWords(message))))
      throw new AgentToolError(
        `Not kept: it may hold only what the person typed in this message, word for word and in one piece. Call it again with exactly that part, in their language. If they did not write it that way, do not keep it; they can add it ${IN_SETTINGS}.`,
      )
    if (chat.standalone && !args.everywhere)
      throw new AgentToolError(
        `Not kept: this chat belongs to no project. Call it again with everywhere only if the person said it is for all projects; otherwise they can add it to a project ${IN_SETTINGS}.`,
      )
    const answer = (kept: Memory, already = false) => ({
      kept: {
        id: kept.id,
        text: kept.text,
        for: kept.projectPath === undefined ? 'every project' : 'this project',
      },
      ...(already ? { already: true } : {}),
    })
    const there = memories
      .of(chat.projectPath)
      .find(
        (one) =>
          (one.projectPath === undefined || !args.everywhere) &&
          plainWords(one.text).join(' ') === words.join(' '),
      )
    if (there) return answer(there, true)
    const kept = this.#save({
      text,
      threadId: caller.threadId,
      ...(args.everywhere ? {} : { projectPath: chat.projectPath }),
    })
    const { id, projectPath } = kept
    this.host.say(caller.threadId, chat.turnId, {
      id,
      text: kept.text,
      ...(projectPath === undefined ? {} : { projectPath }),
    })
    return answer(kept)
  }

  #save(memory: Parameters<MemoryBook['save']>[0]): Memory {
    try {
      return this.host.memories.save(memory)
    } catch (error) {
      if (error instanceof MemoryRefusedError)
        throw new AgentToolError(`Not kept: ${error.message} Tell the person.`)
      throw error
    }
  }
}

/** Characters nobody would see in the line of the chat, but for the joiners that words need. */
const UNSEEN = /(?![\u200c\u200d])\p{C}/gu
const APOSTROPHES = /['’‘ʼ`´]/g
/** Scripts that put no space between words: there each character counts as one. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu

/**
 * The words of a text, without case, punctuation and apostrophes: "We don’t use C++ here." and
 * "we dont use c++ here" are the same. Signs that say something count as words: with `==` and
 * `===`, € and $ or two emojis in each other's place, a sentence says something else.
 */
export function plainWords(text: string): string[] {
  return (
    text
      .replace(APOSTROPHES, '')
      // It only says how the sign before it is drawn.
      .replaceAll('\ufe0f', '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(UNSPACED, ' $& ')
      .match(/[\p{L}\p{M}\p{N}]+[+#%]*|[\p{Sm}\p{Sc}\p{So}]+/gu) ?? []
  )
}

/** Whether all of `words` stand in `message` one behind the other, in this order. */
const inOnePiece = (words: readonly string[], message: readonly string[]): boolean =>
  ` ${message.join(' ')} `.includes(` ${words.join(' ')} `)
