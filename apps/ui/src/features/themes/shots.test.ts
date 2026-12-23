import { builtInTheme, SYNTAX_THEME } from '@harness/themes'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Run = {
  run: boolean
  hand: { at: number; onFrame: (picture: ImageBitmap, at: number) => void }
  onStopped: () => void
  end: ReturnType<typeof vi.fn>
}
const runs: Run[] = []
vi.mock('./wallpaper', () => ({
  sceneColours: () => ({}),
  stoppedBefore: () => undefined,
  runWallpaper: (ask: Omit<Run, 'end'>) => {
    const end = vi.fn()
    runs.push({ ...ask, end })
    return { end }
  },
}))

const picture = () => ({ close: vi.fn() }) as unknown as ImageBitmap
const shot = (id: string) => ({ theme: builtInTheme(id)!, look: 'dark' as const, sliders: {} })

let shots: typeof import('./shots')
beforeEach(async () => {
  runs.length = 0
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.resetModules()
  shots = await import('./shots')
})
afterEach(() => vi.unstubAllGlobals())

describe('small pictures of wallpapers', () => {
  it('are drawn one after the other, each once', () => {
    const [first, second, again] = [vi.fn(), vi.fn(), vi.fn()]
    shots.askShot(shot('pines'), first)
    shots.askShot(shot('signal'), second)
    shots.askShot(shot('pines'), again)
    expect(runs).toHaveLength(1)
    const drawn = picture()
    runs[0]!.hand.onFrame(drawn, 12)
    expect(runs[0]!.end).toHaveBeenCalled()
    expect(first).toHaveBeenCalledWith({ picture: drawn, at: 12 })
    expect(again).toHaveBeenCalledTimes(1)
    expect(runs).toHaveLength(2)
    const later = vi.fn()
    shots.askShot(shot('pines'), later)
    expect(later).toHaveBeenCalledWith({ picture: drawn, at: 12 })
    expect(runs).toHaveLength(2)
  })

  it('that nobody waits for any more are not drawn', () => {
    shots.askShot(shot('pines'), vi.fn())
    const back = shots.askShot(shot('signal'), vi.fn())
    shots.askShot(shot('dahlia'), vi.fn())
    back()
    runs[0]!.hand.onFrame(picture(), 12)
    expect(runs).toHaveLength(2)
    runs[1]!.hand.onFrame(picture(), 12)
    expect(runs).toHaveLength(2)
  })

  it('that cannot be drawn leave the still colour and let the next one through', () => {
    const none = vi.fn()
    shots.askShot({ theme: SYNTAX_THEME, look: 'dark', sliders: {} }, none)
    expect(none).toHaveBeenCalledWith(undefined)
    const failed = vi.fn()
    shots.askShot(shot('pines'), failed)
    shots.askShot(shot('signal'), vi.fn())
    runs[0]!.onStopped()
    expect(failed).toHaveBeenCalledWith(undefined)
    expect(runs).toHaveLength(2)
  })

  it('move on from where they stand and stay where they stop', () => {
    shots.askShot(shot('pines'), vi.fn())
    const [still, one, two] = [picture(), picture(), picture()]
    runs[0]!.hand.onFrame(still, 12)
    const seen = vi.fn()
    const stop = shots.moveShot(shot('pines'), seen)
    expect(runs[1]).toMatchObject({ run: true, hand: { at: 12 } })
    runs[1]!.hand.onFrame(one, 12.1)
    runs[1]!.hand.onFrame(two, 12.2)
    expect(seen).toHaveBeenCalledTimes(2)
    expect(one.close).toHaveBeenCalled()
    stop()
    expect(runs[1]!.end).toHaveBeenCalled()
    expect(still.close).toHaveBeenCalled()
    const later = vi.fn()
    shots.askShot(shot('pines'), later)
    expect(later).toHaveBeenCalledWith({ picture: two, at: 12.2 })
  })
})
