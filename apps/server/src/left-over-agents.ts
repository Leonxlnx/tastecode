import { reapOrphanedProcesses } from '@harness/proc/kill'

let ended: Promise<void> = Promise.resolve()

/**
 * Ends the agents that a killed server left running for this data folder, while this server
 * already answers. Asking Windows for its processes takes seconds, more on a busy computer, and
 * a server that waits for that before it listens looks like one that does not start.
 *
 * An agent session waits for it (`leftOverAgentsEnded`): one that still runs may hold the very
 * conversation a chat goes on with, and work in its folder.
 */
export function endLeftOverAgents(
  dataFolder: string,
  end: (dataFolder: string) => Promise<{ unread?: true }> = reapOrphanedProcesses,
): void {
  const look = async () => {
    if ((await end(dataFolder)).unread) throw new Error('the running programs could not be read')
  }
  // On a full processor the first look may get no answer; the agents would run on beside theirs.
  ended = look()
    .catch(look)
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      console.error(`[server] ending the agents of an earlier run failed: ${reason}`)
    })
}

/** Resolves once none is left, or ending them failed; never rejects. */
export function leftOverAgentsEnded(): Promise<void> {
  return ended
}
