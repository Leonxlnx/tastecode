import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { AGAIN_MS, NOT_NEEDED_MS, prepareGit } from '@harness/proc/git'
import { killTree, leaveRunning } from '@harness/proc/kill'

// Match the former execFile limits independently on both pipes.
const OUTPUT_LIMIT = 256 * 1024 * 1024

// ls-files -v -z prefixes each nonempty record with its flag and a space.
// Keep just the prefix position across pipe chunks, including a split "H ".
export class IndexFlags {
  #prefix = 0
  #valid = true

  push(chunk: string): void {
    for (let i = 0; this.#valid && i < chunk.length; i++) {
      if (this.#prefix === 2) {
        const end = chunk.indexOf('\0', i)
        if (end === -1) return
        this.#prefix = 0
        i = end
      } else if (this.#prefix === 1) {
        this.#valid = chunk[i] === ' '
        this.#prefix = 2
      } else if (chunk[i] !== '\0') {
        this.#valid = chunk[i] === 'H'
        this.#prefix = 1
      }
    }
  }

  trusted(): boolean {
    return this.#valid && this.#prefix !== 1
  }
}

/** One start of the read, and how much it has printed. */
type Probe = {
  child: ChildProcessWithoutNullStreams
  flags: IndexFlags
  stdoutBytes: number
  stderrBytes: number
}

const silent = ({ stdoutBytes, stderrBytes }: Probe) => stdoutBytes + stderrBytes === 0

/**
 * Status can hide edits to assume-unchanged and skip-worktree entries. A turn waits for this, so
 * a git that hangs at its start is started once more, by the rules of `runGit` (git.ts).
 */
export async function indexTrustsWorkingTree(cwd: string, timeout = 20_000): Promise<boolean> {
  const start = await prepareGit(['ls-files', '-v', '-z'], { cwd }).catch(() => undefined)
  if (!start) return false
  return new Promise<boolean>((resolve) => {
    const probes: Probe[] = []
    let settled = false
    const settle = () => {
      if (settled) return false
      settled = true
      clearTimeout(limit)
      clearTimeout(again)
      return true
    }
    const fail = () => {
      if (!settle()) return
      const stopped = probes.map(({ child }) => {
        // A descendant can keep pipes open after Git exits. Release our ends before cleanup.
        child.stdout.removeAllListeners('data')
        child.stderr.removeAllListeners('data')
        child.stdin.destroy()
        child.stdout.destroy()
        child.stderr.destroy()
        return killTree(child)
      })
      void Promise.allSettled(stopped).then(() => resolve(false))
    }
    const launch = () => {
      const probe: Probe = {
        child: start(),
        flags: new IndexFlags(),
        stdoutBytes: 0,
        stderrBytes: 0,
      }
      const { child, flags } = probe
      probes.push(probe)
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        if (settled) return
        probe.stdoutBytes += Buffer.byteLength(chunk)
        if (probe.stdoutBytes > OUTPUT_LIMIT) fail()
        else flags.push(chunk)
      })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        probe.stderrBytes += Buffer.byteLength(chunk)
        if (probe.stderrBytes > OUTPUT_LIMIT) fail()
      })
      child.stdout.once('error', fail)
      child.stderr.once('error', fail)
      child.once('error', fail)
      child.once('close', (code) => {
        if (settled) return
        // It never ran (Windows had no room for it): the other start has the answer.
        if (code !== 0 && silent(probe) && (again || probes.length > 1))
          return void probes.splice(probes.indexOf(probe), 1)
        settle()
        for (const other of probes) if (other !== probe) leaveRunning(other.child, NOT_NEEDED_MS)
        resolve(code === 0 && flags.trusted())
      })
    }
    const tryLaunch = () => {
      try {
        launch()
      } catch {
        // The other one may still answer.
        if (probes.length === 0) fail()
      }
    }
    const limit = setTimeout(fail, timeout)
    let again: NodeJS.Timeout | undefined = setTimeout(
      () => {
        again = undefined
        if (!probes.every(silent)) return
        // The second has the whole limit, as it has there.
        limit.refresh()
        tryLaunch()
      },
      Math.min(AGAIN_MS, timeout / 2),
    )
    tryLaunch()
  })
}
