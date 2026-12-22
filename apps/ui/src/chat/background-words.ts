/** The words for what a chat goes on with after its turn, and for what of it was lost. */
import type { ChatBackground } from '@yolren/contracts'

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`

/** "2 helpers working", "1 background task running", "2 helpers and 1 background task running". */
export function goesOnWords({ agents, commands }: Pick<ChatBackground, 'agents' | 'commands'>) {
  const helpers = counted(agents, 'helper')
  const tasks = counted(commands, 'background task')
  if (agents && commands) return `${helpers} and ${tasks} running`
  return agents ? `${helpers} working` : `${tasks} running`
}

/** A finished chat's notification: what its agent left running is said with it. */
export const finishedWords = (background: Pick<ChatBackground, 'commands'> | undefined) =>
  background?.commands
    ? `Finished, ${counted(background.commands, 'background task')} still running`
    : 'Finished'

export const lostWords = (count: number) =>
  count === 1
    ? '1 background task stopped before it finished'
    : `${count} background tasks stopped before they finished`

/** What was lost, by the names the list carries: "pnpm test, Read the parser and 3 more". */
export function lostNames({ count, names }: { count: number; names: readonly string[] }) {
  const more = count - names.length
  if (more > 0) return `${names.join(', ')} and ${more} more`
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join()
}
