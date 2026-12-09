/**
 * A message on its way out: the chat box's parts (message.ts: text, and attachments where
 * they sit) made into what the host takes. An image goes as its bytes, with a small
 * preview that stays with the chat; a file goes by its path (the agent reads it itself),
 * or, one with no path (pasted), as its text when it's small enough to be text.
 *
 * Also how the chat box's choices map onto an agent: which of the picker's models an agent
 * can run, and by what name.
 */
import type { AgentId, ChatEffort, ChatMode, ChatPart, ChatSetup } from '@yolren/contracts'
import { pathOf } from '../features/answers/paths'
import type { Attachment, Part } from '../message'
import { agentOf, canRun, carryEffort, defaultModel, modelById, modelKey } from '../models'

/** The longest side of a kept preview, in pixels. */
const THUMB = 96
/** The most of a pathless file that's sent as text. */
const TEXT_MAX = 200_000

function base64(bytes: Uint8Array) {
  let binary = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(binary)
}

/** A small JPEG of an image, as a data URL; nothing if it can't be drawn. */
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
    return canvas.toDataURL('image/jpeg', 0.72)
  } catch {
    return undefined
  }
}

/** The message's parts for the host, in the order they were written. */
export async function outgoing(
  parts: Part[],
  attachments: ReadonlyMap<number, Attachment>,
): Promise<ChatPart[]> {
  const out: ChatPart[] = []
  for (const part of parts) {
    if ('text' in part) {
      out.push({ text: part.text.replace(/(^|\n)• /g, '$1- ') })
      continue
    }
    const item = attachments.get(part.attachment)
    if (!item) continue
    if (item.kind === 'image') {
      const data = base64(new Uint8Array(await item.file.arrayBuffer()))
      const thumb = await thumbOf(item.file)
      out.push({
        image: { name: item.name, mime: item.file.type, data, ...(thumb ? { thumb } : {}) },
      })
      continue
    }
    const path = pathOf(item.file)
    if (path) out.push({ file: { name: item.name, path } })
    else if (item.file.size <= TEXT_MAX)
      out.push({ file: { name: item.name, text: await item.file.text() } })
    else out.push({ file: { name: item.name } })
  }
  return out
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

/** The picker's model for an agent's (by the agent's own id for it; none named: the
    agent's default). Null when the agent doesn't list it. */
export function pickerModel(agent: AgentId, model: string): string | null {
  const owner = agentOf(agent)
  const listed = owner?.models ?? []
  const own = model
    ? listed.find((one) => one.id === model)
    : (listed.find((one) => one.default) ?? listed[0])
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
  }
}

/* ---------- What the chat box starts on ---------- */

const KEY = 'yolren.chat.setup'

type Choices = { effort: ChatEffort; mode: ChatMode; questions: boolean }

/** The effort, permissions and whether the agent may ask you things, as you last chose
    them, for the next new chat. A new chat asks first, and may ask you questions, until
    you choose otherwise. */
export function loadChoices(): Choices {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as {
      effort?: unknown
      mode?: unknown
      questions?: unknown
    } | null
    return {
      effort: typeof saved?.effort === 'string' ? saved.effort : 'high',
      mode: ['ask', 'auto', 'review', 'full'].includes(saved?.mode as string)
        ? (saved!.mode as ChatMode)
        : 'ask',
      questions: saved?.questions !== false,
    }
  } catch {
    return { effort: 'high', mode: 'ask', questions: true }
  }
}

export function saveChoices(choices: Choices) {
  try {
    localStorage.setItem(KEY, JSON.stringify(choices))
  } catch {
    // Not kept: it lasts until the app closes.
  }
}
