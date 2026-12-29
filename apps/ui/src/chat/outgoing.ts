import { voiceMessageMs } from '@harness/contracts/voice-message'
import type { AgentId, ChatEffort, ChatMode, ChatPart, ChatSetup } from '@yolren/contracts'
import { pathOf } from '../features/answers/paths'
import { keepSent } from '../features/voice/recordings'
import { listedAs } from '../listed-as'
import { mentionWords, type Attachment, type Part } from '../message'
import { agentOf, canRun, carryEffort, defaultModel, modelById, modelKey } from '../models'

/** The longest side of a kept preview, in pixels. */
const THUMB = 560
/** The most of a pathless file that's sent as text. */
const TEXT_MAX = 200_000
/** The pictures every agent can look at. Any other kind (SVG, AVIF, HEIC) they can only open as
    the file it is. */
const SEEN = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

function base64(bytes: Uint8Array) {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

async function thumbOf(file: File): Promise<string | undefined> {
  try {
    const picture = await createImageBitmap(file)
    const scale = Math.min(1, THUMB / Math.max(picture.width, picture.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(picture.width * scale))
    canvas.height = Math.max(1, Math.round(picture.height * scale))
    const context = canvas.getContext('2d')
    if (!context) return undefined
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(picture, 0, 0, canvas.width, canvas.height)
    picture.close()
    return canvas.toDataURL('image/jpeg', 0.8)
  } catch {
    return undefined
  }
}

/** Attached files that could not be read as the message was sent: deleted, renamed or saved
    again since they were attached. Nothing of the message has gone; `rest` is what it would be
    without them. */
export class UnreadFiles extends Error {
  constructor(
    readonly files: readonly Attachment[],
    readonly rest: ChatPart[],
  ) {
    super(`could not read ${files.map((one) => one.name).join(', ')}`)
    this.name = 'UnreadFiles'
  }
}

/** The message as the engine takes it. Rejects with `UnreadFiles`, naming every one, when
    an attachment has to be read and can't be. */
export async function outgoing(
  parts: Part[],
  attachments: ReadonlyMap<number, Attachment>,
): Promise<ChatPart[]> {
  const out: ChatPart[] = []
  const unread: Attachment[] = []
  // Words run on into the words before them: a mentioned file is words too.
  const say = (text: string) => {
    const last = out.at(-1)
    if (last && 'text' in last) out[out.length - 1] = { text: last.text + text }
    else out.push({ text })
  }
  for (const part of parts) {
    if ('text' in part) {
      say(part.text.replace(/(^|\n)• /g, '$1- '))
      continue
    }
    const item = attachments.get(part.attachment)
    if (!item) continue
    // A file mentioned with @ goes in the words as @ and its path in the chat's folder
    // (mentionWords): every agent reads it the same way, and its text is not put in.
    if (item.kind === 'mention') {
      say(mentionWords(item.name))
      continue
    }
    try {
      out.push(await sentAs(item))
    } catch {
      unread.push(item)
    }
  }
  if (unread.length) throw new UnreadFiles(unread, out)
  return out
}

/** Whether an attachment goes as a picture: one of a kind no agent can look at goes as the file
    it is, by its path or as its text. */
export function goesAsPicture(item: Attachment | undefined): boolean {
  if (item?.kind !== 'image') return false
  const { type, size } = item.file
  if (SEEN.has(type)) return true
  return pathOf(item.file) === undefined && !(type === 'image/svg+xml' && size <= TEXT_MAX)
}

/** A file or picture as it goes: read here, unless its path says it all. */
async function sentAs(item: Exclude<Attachment, { kind: 'mention' }>) {
  const { name, file } = item
  const path = pathOf(file)
  if (goesAsPicture(item)) {
    const data = base64(new Uint8Array(await file.arrayBuffer()))
    const thumb = await thumbOf(file)
    return {
      image: {
        name,
        mime: file.type,
        data,
        ...(thumb ? { thumb } : {}),
        ...(path ? { path } : {}),
      },
    }
  }
  if (path) return { file: { name, path } }
  const ms = voiceMessageMs(name)
  if (ms !== undefined) {
    const wav = await file.arrayBuffer()
    keepSent(name, wav, ms)
    return { file: { name, voice: base64(new Uint8Array(wav)) } }
  }
  if (file.size <= TEXT_MAX) return { file: { name, text: await file.text() } }
  return { file: { name } }
}

/** The agent that runs one of the picker's models, and the agent's own id for it; null for
    a model no agent you can use lists (or none has been heard from yet). */
export function runs(model: string): { agent: AgentId; model: string } | null {
  const entry = modelById(model)
  const agent = entry.provider.id ? agentOf(entry.provider.id) : undefined
  if (!agent || !canRun(agent) || !entry.provider.models.some((one) => one.id === entry.id))
    return null
  return { agent: agent.id, model: entry.model }
}

/** The picker's model for an agent's (by the agent's own id for it, or another it was saved
    under; none named: the agent's default). Null when the agent has nothing like it. */
export function pickerModel(agent: AgentId, model: string): string | null {
  const owner = agentOf(agent)
  const listed = owner?.models ?? []
  const own = model ? listedAs(listed, model) : (listed.find((one) => one.default) ?? listed[0])
  return owner && own ? modelKey(owner.id, own.id) : null
}

/** The permission mode a chat on this agent runs in when you ask for `mode`: that one where
    the agent can run it, else the most careful one it can (spec 4.6; access is never widened
    by more than the agent forces). */
export function runnableMode(agent: AgentId | undefined, mode: ChatMode): ChatMode {
  const modes = agent ? agentOf(agent)?.modes : undefined
  if (!modes || modes.length === 0 || modes.includes(mode)) return mode
  return modes[0]!
}

/** A new chat's whole setup, for one started outside the chat box (a pull request): the
    model given, else the agents' default, at the effort and permissions you chose last, each
    as its agent can run them. With no agent heard from it names none, and the engine starts
    the chat on its own default. */
export function newSetup(model: string | undefined, choices = loadChoices()): ChatSetup {
  const runner = (model ? runs(model) : null) ?? runs(defaultModel())
  const entry = runner ? modelById(modelKey(runner.agent, runner.model)) : undefined
  const effort = !entry
    ? ''
    : entry.efforts.includes(choices.effort)
      ? choices.effort
      : carryEffort(choices.effort, undefined, entry)
  return {
    agent: runner?.agent ?? '',
    model: runner?.model ?? '',
    effort,
    mode: runnableMode(runner?.agent, choices.mode),
    ...(choices.questions ? {} : { questions: false }),
    ...(choices.wait === null ? {} : { wait: choices.wait }),
  }
}

const KEY = 'yolren.chat.setup'

type Choices = {
  effort: ChatEffort
  mode: ChatMode
  questions: boolean
  /** Minutes a question waits for you before the agent goes on by itself; null: no limit. */
  wait: number | null
}

export function loadChoices(): Choices {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as {
      effort?: unknown
      mode?: unknown
      questions?: unknown
      wait?: unknown
    } | null
    return {
      effort: typeof saved?.effort === 'string' ? saved.effort : 'high',
      mode: ['ask', 'auto', 'review', 'full'].includes(saved?.mode as string)
        ? (saved!.mode as ChatMode)
        : 'ask',
      questions: saved?.questions !== false,
      wait: typeof saved?.wait === 'number' && saved.wait >= 1 ? saved.wait : null,
    }
  } catch {
    return { effort: 'high', mode: 'ask', questions: true, wait: null }
  }
}

export function saveChoices(choices: Choices) {
  try {
    localStorage.setItem(KEY, JSON.stringify(choices))
  } catch {}
}
