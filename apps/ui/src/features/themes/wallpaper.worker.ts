/** One wallpaper program in a thread of its own (wallpaper-engine.ts); the page ends the thread. */
import { compileFaults } from '@harness/themes/glsl'
import {
  WallpaperEngine,
  type WallpaperReply,
  type WallpaperScene,
  type WallpaperStart,
} from './wallpaper-engine'

export type WallpaperCommand =
  | ({ type: 'start' } & WallpaperStart)
  | { type: 'scene'; scene: Partial<WallpaperScene> }
  | { type: 'run'; run: boolean }
  | { type: 'step'; seconds: number | null }

const scope = self as unknown as {
  onmessage: ((e: MessageEvent<WallpaperCommand>) => void) | null
  postMessage: (reply: WallpaperReply, transfer?: Transferable[]) => void
}
let engine: WallpaperEngine | undefined

scope.onmessage = ({ data }) => {
  if (data.type === 'start') {
    engine = new WallpaperEngine(
      data,
      (reply) => scope.postMessage(reply, reply.type === 'frame' ? [reply.picture] : []),
      compileFaults,
    )
    void engine.live()
  } else if (data.type === 'scene') engine?.set(data.scene)
  else if (data.type === 'run') engine?.run(data.run)
  else engine?.step(data.seconds)
}
