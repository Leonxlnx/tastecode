/**
 * How the Files editor's agent runs (panel/CodeEditor.tsx, its agent box): on the model in
 * use (the chat box's last pick, as a pull request's chat takes it), quick (the model's
 * `low` level where it has one, else its lowest), and editing without asking where its
 * agent can run that (it's told to touch only the one file). Everything is read from what
 * the agents declare (their models' levels, their modes): it names no agent of its own.
 * With no agent heard from it names none, and the engine starts the chat on its default.
 */
import type { ChatSetup } from '@yolren/contracts'
import { lastChatModel, modelById, modelKey } from '../models'
import { newSetup, runnableMode } from './outgoing'

export function editSetup(model: string | undefined = lastChatModel()): ChatSetup {
  const { agent, model: own } = newSetup(model)
  const efforts = agent ? modelById(modelKey(agent, own)).efforts : []
  return {
    agent,
    model: own,
    effort: efforts.includes('low') ? 'low' : (efforts[0] ?? ''),
    mode: runnableMode(agent || undefined, 'auto'),
  }
}
