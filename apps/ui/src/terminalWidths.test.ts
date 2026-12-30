// @vitest-environment happy-dom
import { Terminal } from '@xterm/xterm'
import { expect, it } from 'vitest'
import { countWidths } from './terminalWidths'

it('gives an emoji the room of two letters, so it covers nothing', async () => {
  const term = new Terminal({ cols: 40, rows: 4, allowProposedApi: true })
  countWidths(term)
  await new Promise<void>((done) => term.write('plant 🌱 done, 水, ä', done))
  const line = term.buffer.active.getLine(0)!
  const cells = Array.from({ length: 20 }, (_, at) => line.getCell(at)!)
  expect(cells.slice(5, 10).map((cell) => [cell.getChars(), cell.getWidth()])).toEqual([
    [' ', 1],
    ['🌱', 2],
    ['', 0],
    [' ', 1],
    ['d', 1],
  ])
  expect(cells.find((cell) => cell.getChars() === '水')?.getWidth()).toBe(2)
  term.dispose()
})
