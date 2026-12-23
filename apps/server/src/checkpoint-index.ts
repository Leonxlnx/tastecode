import { startGit } from '@harness/proc/git'
import { killTree } from '@harness/proc/kill'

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

/** Status can hide edits to assume-unchanged and skip-worktree entries. */
export async function indexTrustsWorkingTree(cwd: string, timeout = 20_000): Promise<boolean> {
  const first = await readFlags(cwd, timeout)
  // On Windows a git process now and then hangs at its start: the next one does not.
  return first === 'silent' ? (await readFlags(cwd, timeout)) === true : first
}

/** `silent`: git was stopped at the limit before it had said a word. */
async function readFlags(cwd: string, timeout: number): Promise<boolean | 'silent'> {
  try {
    const child = await startGit(['ls-files', '-v', '-z'], { cwd })
    return await new Promise<boolean | 'silent'>((resolve) => {
      const flags = new IndexFlags()
      let stdoutBytes = 0
      let stderrBytes = 0
      let failed = false
      const fail = () => stop(false)
      const stop = (answer: false | 'silent') => {
        if (failed) return
        failed = true
        clearTimeout(timer)
        // A descendant can keep pipes open after Git exits. Release our ends before cleanup.
        child.stdout.removeAllListeners('data')
        child.stderr.removeAllListeners('data')
        child.stdin.destroy()
        child.stdout.destroy()
        child.stderr.destroy()
        void killTree(child).then(
          () => resolve(answer),
          () => resolve(answer),
        )
      }
      // Match the former execFile limits independently on both pipes.
      const limit = 256 * 1024 * 1024
      const timer = setTimeout(
        () => stop(stdoutBytes + stderrBytes === 0 ? 'silent' : false),
        timeout,
      )
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        stdoutBytes += Buffer.byteLength(chunk)
        if (stdoutBytes > limit) fail()
        else flags.push(chunk)
      })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        stderrBytes += Buffer.byteLength(chunk)
        if (stderrBytes > limit) fail()
      })
      child.stdout.once('error', fail)
      child.stderr.once('error', fail)
      child.once('error', fail)
      child.once('close', (code) => {
        clearTimeout(timer)
        if (!failed) resolve(code === 0 && flags.trusted())
      })
    })
  } catch {
    return false
  }
}
