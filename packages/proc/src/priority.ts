import os from 'node:os'

/**
 * Lets the server answer while other programs keep the processor full: `pid` is the server, or 0
 * for the process that asks.
 *
 * It answers every request on one thread and mostly waits. With all cores busy for hours Windows
 * let that thread wait too, for seconds at a time and with nothing of ours running, and the
 * window took a server that was only waiting its turn for a lost one. Sharing one core with
 * three busy programs, a start took 16 s and its longest pause between two answers was 15 s;
 * one step above normal it was 1.1 s and 0.7 s.
 *
 * Windows only. A program started from there has normal priority again, so agents and the
 * commands they run get no more than before; elsewhere children would inherit it, and raising it
 * needs an administrator.
 */
export function answerFirst(
  pid = 0,
  platform: NodeJS.Platform = process.platform,
  setPriority: (pid: number, priority: number) => void = os.setPriority,
): void {
  if (platform !== 'win32') return
  try {
    setPriority(pid, os.constants.priority.PRIORITY_ABOVE_NORMAL)
  } catch {
    // Gone meanwhile, or a computer that forbids it: it runs as every other program does.
  }
}
