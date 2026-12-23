/**
 * Lets this process outlive whoever reads its output. A terminal or a program that started it
 * can go away first, and the next `console.log` would then end the process with an uncaught
 * "EPIPE: broken pipe". Any other error of the two streams still counts.
 *
 * Every later write reports the closed pipe again, so the listeners stay.
 */
export function surviveClosedOutput(): void {
  for (const stream of [process.stdout, process.stderr])
    stream.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EPIPE' && error.code !== 'ERR_STREAM_DESTROYED') throw error
    })
}
