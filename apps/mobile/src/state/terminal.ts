import type { DataOf, ResultOf } from '@harness/contracts'
import type { Connection } from '../link/connection'

type Status = ResultOf<'terminal.watch'>
type Output = DataOf<'terminal.output'>
type Link = Pick<Connection, 'on' | 'onGap'>

/** Swift asks for the next batch only after painting the last. Keep at most one server
 * tail while it is busy. Offsets count JS UTF-16 code units, not bytes or glyphs. */
export class TerminalReader {
  private off: (() => void)[]
  private tail = ''
  private next = 0
  private recovery = true
  private stopped = false
  private wake?: () => void
  private exit?: number | null
  private missing = false
  private gap = 0

  private size?: { columns: number; rows: number }
  private resized = false
  private subscribed = false

  constructor(
    link: Link,
    readonly id: string,
    readonly token: string,
    private subscribe: () => Promise<Status>,
    private unsubscribe: () => void,
  ) {
    this.off = [
      link.on('terminal.output', (event) => {
        if (event.terminalId === id) this.append(event)
      }),
      link.on('terminal.size', (event) => {
        if (event.terminalId !== id) return
        this.size = { columns: event.columns, rows: event.rows }
        this.resized = true
        this.wake?.()
      }),
      link.on('terminal.exit', (event) => {
        if (event.terminalId !== id) return
        this.exit = event.exitCode
        this.wake?.()
      }),
      link.onGap(() => this.recover()),
    ]
  }

  stop(notify = true) {
    if (this.stopped) return
    if (notify && this.subscribed) this.unsubscribe()
    this.stopped = true
    this.off.forEach((remove) => remove())
    this.wake?.()
  }

  private recover() {
    this.gap++
    this.recovery = true
    this.wake?.()
  }

  private append({ data, outputOffset }: Output) {
    if (outputOffset === undefined) return this.recover()
    if (outputOffset > this.next) {
      this.tail = ''
      if (!this.recovery) this.recover()
    }
    const skip = Math.max(0, this.next - outputOffset)
    if (skip >= data.length) return
    this.next = outputOffset + data.length
    this.tail += data.slice(skip)
    if (this.tail.length > 200_000) this.tail = this.tail.slice(-200_000)
    this.wake?.()
  }

  private async sync() {
    const gap = this.gap
    this.subscribed = true
    this.resized = false
    const status = await this.subscribe()
    if (this.stopped || gap !== this.gap) return
    if (!this.resized) this.size = { columns: status.columns, rows: status.rows }
    this.missing = status.status === 'unknown'
    if (status.status === 'exited') this.exit = status.exitCode
    // A push can beat the response. Join only the suffix beyond its snapshot.
    const end = status.outputOffset + status.output.length
    const start = this.next - this.tail.length
    if (end < start) return
    const suffix = this.tail.slice(Math.max(0, end - start))
    this.tail = (status.output + suffix).slice(-200_000)
    this.next = end + suffix.length
    this.recovery = false
  }

  async read(offset: number) {
    if (!this.recovery && !this.resized && !this.tail && this.exit === undefined && !this.stopped) {
      await new Promise<void>((resolve) => {
        this.wake = resolve
      })
      this.wake = undefined
    }
    for (let i = 0; i < 3 && this.recovery && !this.stopped; i++) await this.sync()
    if (this.stopped) throw new Error('Terminal view closed.')
    if (this.recovery)
      throw new Error('Output changed too quickly. Reconnect to see the latest lines.')
    const start = this.next - this.tail.length
    const reset = offset < start || offset > this.next
    const data = reset ? this.tail : this.tail.slice(offset - start)
    this.tail = ''
    this.resized = false
    return {
      ...this.size,
      data,
      offset: this.next,
      reset,
      missing: this.missing,
      ended: this.missing || this.exit !== undefined,
      exitCode: this.exit,
    }
  }
}
