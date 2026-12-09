// First, before anything that reads the server's messages: it tells Zod not to compile its
// checks with `new Function`, which the page's content security policy doesn't allow.
import { isStartupBenchmark, reportStartupMilestone } from './engine/core/dev-runtime'
// Then, before anything reads its setting: the classic interface's settings that mean the same.
import './features/upgrade/classic-settings'
import './styles/tokens.css'
import './styles/desktop.css'
import { StrictMode, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Recover } from './Recover'
import { startZoom } from './zoom'

document.documentElement.dataset['platform'] = window.yolren?.platform ?? 'web'
// Which native material shows through the sidebar; 'none' means the page paints it solid.
document.documentElement.dataset['material'] = window.yolren?.material ?? 'none'
// Full screen (data-fullscreen): the window buttons are hidden, so their room is given back.
window.yolren?.onFullScreen?.((full) => {
  if (full) document.documentElement.dataset['fullscreen'] = ''
  else delete document.documentElement.dataset['fullscreen']
})

// Files dropped anywhere but a drop target (the chat box) would open in the window in place
// of the app. Elsewhere a file drag shows it can't land, and a drop does nothing. A target
// that takes the drag has already prevented the default, so it's left alone.
window.addEventListener('dragover', (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'none'
})
window.addEventListener('drop', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})

// Nothing here listens for an animation starting its next round, and nothing may: with one
// such listener anywhere in the document, Chromium does a whole frame of work on the page's
// main thread at every round of every looping animation, instead of leaving them to the
// compositor. React asks for every event there is on its root as it starts, that one too, so
// with a chat running (its marks were a few dozen looping CSS dots then, icons.tsx's
// RunningIcon; a worker draws them now) the page restyled and repainted on every frame for
// as long as the agent worked, which made everything else slow (the user: "why does it lag
// so much"). So that listener is never added: other things loop too (a loading sheen, a
// spinning Refresh). Measured in the window: 80 frames of main-thread work in 1.5s at rest
// with six marks running, none without the listener.
const listen = EventTarget.prototype.addEventListener
EventTarget.prototype.addEventListener = function (
  this: EventTarget,
  ...args: Parameters<typeof listen>
) {
  if (/^(webkit)?animationiteration$/i.test(args[0])) return
  return listen.apply(this, args)
}

// The desktop's startup benchmark times the page by these marks; only its launches ask for them.
if (isStartupBenchmark) reportStartupMilestone('module-loaded')

function StartupMarks() {
  useLayoutEffect(() => {
    reportStartupMilestone('react-commit')
    const frame = window.requestAnimationFrame(() => reportStartupMilestone('first-frame'))
    return () => window.cancelAnimationFrame(frame)
  }, [])
  return null
}

// The zoom you left it at, before anything is drawn.
startZoom()

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      {isStartupBenchmark ? <StartupMarks /> : null}
      <Recover>
        <App />
      </Recover>
    </StrictMode>,
  )
}
