/**
 * Going back (`chat.checkpoints`, `chat.changedSince`, `chat.restore`, `chat.undoRestore`,
 * `chat.undoTurn`, `chat.putBackTurn`), on the server's checkpoints: before each turn that could write it keeps
 * where the chat's folder stood (`thread.checkpoints`), says what changed since one
 * (`thread.changedSince`), puts files and chat back to one (`thread.restore`, which hands
 * back what undoes it, `thread.undoRestore`), and undoes the newest turn's changes on their
 * own (`thread.undoTurnChanges`, taken back by `thread.putBackTurnChanges`). The classic client's Restore and Undo do the same
 * (apps/web App.tsx, RollbackDialog.tsx, checkpoint-index.ts).
 *
 * A checkpoint is named by its prompt's first words; which of your messages it stands before
 * is found the classic client's way (`matchCheckpoints`).
 */
import type { ChatCheckpoint, ChatItem, RestoreClientMessage } from '@yolren/contracts'
import type { Connection, Emit } from '../core/types'
import { sentWords } from './items'
import type { ChatMirror } from './mirror'

/** One of the server's checkpoints (`thread.checkpoints`). */
export type ServerCheckpoint = { id: number; seq: number; label: string; createdAt: number }

/** The server's words for an undo it no longer keeps. */
const EXPIRED = /can[’']t be put back any more/i

/** How long a checkpoint's name is at most: the server's (slice-code-units.ts). */
const LABEL_UNITS = 60

/** A checkpoint's name for a prompt, as the server makes it (slice-code-units.ts). */
export function checkpointLabel(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= LABEL_UNITS) return trimmed || 'Turn'
  let cut = trimmed.slice(0, LABEL_UNITS)
  // Not in the middle of a character that takes two code units.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  cut = cut.trimEnd()
  return cut ? `${cut}…` : 'Turn'
}

/** Older servers cut a long name without the ellipsis: it's found under both. */
function aliasOf(label: string): string | undefined {
  if (label.length < LABEL_UNITS - 1 || label.endsWith('…')) return undefined
  const trimmed = label.trimEnd()
  return trimmed ? `${trimmed}…` : undefined
}

/**
 * Which of your messages each checkpoint stands before (the classic client's
 * checkpoint-index.ts). Only a turn's first message, sent through TasteCode (`local:` ids,
 * whose times are when they were sent), is matched: by its name, to the first checkpoint
 * taken at or after it was sent. Where the count of messages and checkpoints of one name
 * differs (a page of the chat not read yet, a start that failed) none of them is matched:
 * a wrong guess would put the chat back to the wrong place.
 */
export function matchCheckpoints(
  items: readonly ChatItem[],
  checkpoints: readonly ServerCheckpoint[],
): ChatCheckpoint[] {
  if (checkpoints.length === 0) return []
  const byLabel = new Map<string, ServerCheckpoint[]>()
  for (const checkpoint of checkpoints) {
    const alias = aliasOf(checkpoint.label)
    for (const key of alias ? [checkpoint.label, alias] : [checkpoint.label]) {
      const list = byLabel.get(key)
      if (list) list.push(checkpoint)
      else byLabel.set(key, [checkpoint])
    }
  }
  for (const list of byLabel.values()) list.sort((a, b) => a.createdAt - b.createdAt)

  // Each turn's first message (one sent into a turn under way has no checkpoint of its own),
  // and the end of the turn it started.
  const prompts = new Map<string, { id: string; at: number }[]>()
  const turnOf = new Map<string, string>()
  let prompt: string | undefined
  let inTurn = false
  for (const item of items) {
    if (item.kind === 'turn') {
      if (prompt) turnOf.set(prompt, item.id)
      prompt = undefined
      inTurn = false
      continue
    }
    if (item.kind !== 'user' || item.queued) continue
    if (inTurn) continue
    inTurn = true
    if (!item.id.startsWith('local:')) continue
    const words = sentWords(item.parts)
    if (!words.trim()) continue
    prompt = item.id
    const label = checkpointLabel(words)
    const group = prompts.get(label) ?? []
    group.push({ id: item.id, at: item.at })
    prompts.set(label, group)
  }

  const found: ChatCheckpoint[] = []
  for (const [label, group] of prompts) {
    const candidates = byLabel.get(label)
    if (!candidates || candidates.length !== group.length) continue
    const used = new Set<ServerCheckpoint>()
    const pairs: ChatCheckpoint[] = []
    for (const one of group) {
      // Sent first, then the folder was saved: never an earlier checkpoint.
      const next = candidates.find((candidate) => candidate.createdAt >= one.at)
      if (!next || used.has(next)) break
      used.add(next)
      const turn = turnOf.get(one.id)
      pairs.push({ id: next.id, item: one.id, label: next.label, ...(turn ? { turn } : {}) })
    }
    if (pairs.length === group.length) found.push(...pairs)
  }
  return found.sort((a, b) => a.id - b.id)
}

/** What going back needs of an opened chat. */
export type Restorable = { ui: string; thread: string | undefined; mirror: ChatMirror }

export function createCheckpoints<C extends Restorable>(deps: {
  request: Connection['request']
  emit: Emit
  on: Connection['on']
  /** An opened chat, by the window's id; by the server's. */
  chatOf: (ui: string) => C | undefined
  byThread: (thread: string) => C | undefined
  /** Reads the chat again from the server and sends it to the window whole. */
  reload: (chat: C) => Promise<void>
  why: (error: unknown) => string
}) {
  const { request, emit, chatOf, reload, why } = deps
  /** The checkpoints last read for a chat, by the window's id: its Undo is told again
      from them when a turn's change comes in after its end. */
  const known = new Map<string, ServerCheckpoint[]>()
  /** What puts back the last undone turn of a chat (the server's `undo`), until its next turn. */
  const putBacks = new Map<string, { turnId: string; undo: string }>()

  /** The newest turn's change, as the window's Undo takes it. */
  function undoOf(chat: C): { undo?: string; undone?: string; putBack?: boolean } {
    const last = chat.mirror.lastDiff
    if (!last || !chat.mirror.has(`turn:${last.turnId}`) || chat.mirror.running) return {}
    if (last.diff) return { undo: `turn:${last.turnId}` }
    const putBack = putBacks.get(chat.ui)?.turnId === last.turnId
    return { undone: `turn:${last.turnId}`, ...(putBack ? { putBack } : {}) }
  }

  function tell(chat: C) {
    const checkpoints = known.get(chat.ui)
    if (!checkpoints) return
    emit({
      type: 'chat.checkpoints',
      chat: chat.ui,
      checkpoints: matchCheckpoints(chat.mirror.items, checkpoints),
      ...undoOf(chat),
    })
  }

  async function read(chat: C): Promise<void> {
    const threadId = chat.thread
    if (!threadId) return
    try {
      const { checkpoints } = await request('thread.checkpoints', { threadId })
      known.set(chat.ui, checkpoints)
    } catch {
      // None can be read (a server without them, a chat with no folder): none are offered.
      known.set(chat.ui, [])
    }
    tell(chat)
  }

  // A turn's change can come after its end (the server works it out then): its Undo then.
  deps.on('thread.event', ({ threadId, event }) => {
    if (event.type === 'turn.started') {
      const chat = deps.byThread(threadId)
      if (chat) putBacks.delete(chat.ui)
    }
    if (event.type !== 'diff.updated') return
    const chat = deps.byThread(threadId)
    // After the chat's own listener has taken the event in.
    if (chat && known.has(chat.ui)) queueMicrotask(() => tell(chat))
  })

  async function changed(id: string, chat: C | undefined, checkpoint: number) {
    const threadId = chat?.thread
    if (!threadId) return emit({ type: 'chat.changedSince', id, error: why(undefined) })
    try {
      const { files, version } = await request('thread.changedSince', {
        threadId,
        checkpointId: checkpoint,
      })
      emit({ type: 'chat.changedSince', id, files, ...(version ? { version } : {}) })
    } catch (error) {
      emit({ type: 'chat.changedSince', id, error: why(error) })
    }
  }

  /** Does something that changes the chat's files and log, then reads the chat again. */
  async function change(
    id: string,
    chat: C | undefined,
    run: (threadId: string) => Promise<string | undefined>,
  ) {
    const threadId = chat?.thread
    if (!chat || !threadId)
      return emit({ type: 'chat.restored', id, ok: false, error: why(undefined) })
    let undo: string | undefined
    try {
      undo = await run(threadId)
    } catch (error) {
      return emit({ type: 'chat.restored', id, ok: false, error: why(error) })
    }
    // Done on the server: what the window shows is read again, whatever else happens.
    await reload(chat).catch(() => undefined)
    await read(chat)
    emit({ type: 'chat.restored', id, ok: true, ...(undo ? { undo } : {}) })
  }

  function handle(message: RestoreClientMessage) {
    const chat = chatOf(message.chat)
    switch (message.type) {
      case 'chat.checkpoints':
        return void (chat ? read(chat) : undefined)
      case 'chat.changedSince':
        return void changed(String(message.id), chat, Number(message.checkpoint))
      case 'chat.restore':
        return void change(String(message.id), chat, async (threadId) => {
          const { undo } = await request('thread.restore', {
            threadId,
            checkpointId: Number(message.checkpoint),
            ...(message.version ? { expectedVersion: message.version } : {}),
          })
          return undo
        })
      case 'chat.undoRestore':
        return void change(String(message.id), chat, async (threadId) => {
          await request('thread.undoRestore', { threadId, undo: String(message.undo) })
          return undefined
        })
      case 'chat.undoTurn':
        return void change(String(message.id), chat, async (threadId) => {
          const last = chat?.mirror.lastDiff
          // Only the newest change, as it stands: the server checks the same.
          if (!last?.diff || `turn:${last.turnId}` !== message.turn)
            throw new Error('These changes can’t be undone any more.')
          let expectedDiff = last.diff
          if (last.whole !== undefined) {
            // The log gave only a part of it, and the server compares all of it.
            const { diff } = await request('thread.turnDiff', { threadId, turnId: last.turnId })
            if (diff.length !== last.whole)
              throw new Error('These changes can’t be undone any more.')
            expectedDiff = diff
          }
          const { undo } = await request('thread.undoTurnChanges', {
            threadId,
            turnId: last.turnId,
            expectedDiff,
          })
          if (undo) putBacks.set(message.chat, { turnId: last.turnId, undo })
          else putBacks.delete(message.chat)
          return undefined
        })
      case 'chat.putBackTurn':
        return void change(String(message.id), chat, async (threadId) => {
          const undone = putBacks.get(message.chat)
          if (!undone || `turn:${undone.turnId}` !== message.turn)
            throw new Error('This undo can’t be put back any more.')
          await request('thread.putBackTurnChanges', { threadId, undo: undone.undo }).catch(
            (error: unknown) => {
              // Refused for good (its token is gone, as after the server started again): the
              // window's button goes. Files that changed since can be made to fit again.
              if (EXPIRED.test(why(error))) {
                putBacks.delete(message.chat)
                if (chat) tell(chat)
              }
              throw error
            },
          )
          putBacks.delete(message.chat)
          return undefined
        })
    }
  }

  return {
    handle,
    forget: (ui: string) => {
      putBacks.delete(ui)
      return known.delete(ui)
    },
  }
}
