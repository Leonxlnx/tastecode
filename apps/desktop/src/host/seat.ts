/**
 * What starts Claude Code for Settings' Connections and Skills. In TasteCode the server owns
 * agents and their accounts, so the host does not keep any: it uses the `claude` found on
 * this computer with its own default configuration (~/.claude), and writes nothing of its
 * own anywhere.
 */
import type { Seat } from './connect'
import { locate } from './tools'

export async function claudeSeat(
  find: typeof locate = locate,
): Promise<Seat | { problem: string }> {
  const tool = await find('claude')
  if (!tool) return { problem: 'Claude Code isn’t installed on this computer.' }
  return { tool, key: 'claude' }
}
