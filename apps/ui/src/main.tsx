// First, before anything that reads the server's messages: it tells Zod not to compile its
// checks with `new Function`, which the page's content security policy doesn't allow.
import { isStartupBenchmark, reportStartupMilestone } from './engine/core/dev-runtime'
// Then, before anything reads its setting: the classic interface's settings that mean the same.
import './features/upgrade/classic-settings'
// The chat text size you chose: the page that sets it is loaded only when Settings is opened.
import './features/reading/size'
import './styles/tokens.css'
import './styles/desktop.css'
import { StrictMode, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { startResumes } from './chat/resumeWatch'
import { startRenderMark } from './engine/core/render'
import { startAppAnswers } from './features/appctl/answer'
import { startBackdrop } from './features/backdrop/store'
import { startGlass } from './features/glass/store'
import { startDeviceNews } from './features/notify/devices'
import { startThemes } from './features/themes/store'
import { startCloseSide } from './features/tabs/closeSide'
import { startDeleting } from './features/sidebar/deleting'
import { finishDeletions } from './features/sidechat/later'
import { Recover } from './Recover'
import { startTasks } from './tasks'
import { startTheme } from './theme'
import { warmShaders } from './warm'
import { isMainWindow } from './windowKind'
import { startZoom } from './zoom'

document.documentElement.dataset['platform'] = window.yolren?.platform ?? 'web'
document.documentElement.dataset['material'] = window.yolren?.material ?? 'none'
startTheme()
startThemes()
// The clouds or the person's own picture behind the page, over the theme's colours, or the window as glass.
startBackdrop()
startGlass()
// The side tabs' close buttons are on, before anything is drawn.
startCloseSide()
// Drawing in software (no GPU): styles that redraw large areas step aside (engine/core/render.ts).
startRenderMark()
// Chats armed to carry on at their reset go out from the main window only (chat/resume.ts).
if (isMainWindow()) startResumes()
// The agent tools app_read and app_change are answered by the main window only (features/appctl).
if (isMainWindow()) startAppAnswers()
// Steps between devices that ask here are told by the main window only (features/notify).
if (isMainWindow()) startDeviceNews()
// What agents leave running, and a turn's long commands, are listed from the start (tasks.ts).
if (isMainWindow()) startTasks()
// A side chat deleted just before its window closed is deleted by the main window (sidechat/later.ts).
if (isMainWindow()) finishDeletions()
// What a window that closed had still to delete of the sidebar's chats (sidebar/deleting.ts).
if (isMainWindow()) startDeleting()
window.yolren?.onFullScreen?.((full) => {
  if (full) document.documentElement.dataset['fullscreen'] = ''
  else delete document.documentElement.dataset['fullscreen']
})

window.addEventListener('dragover', (e) => {
  if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'none'
})
window.addEventListener('drop', (e) => {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
})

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
if (window.yolren) warmShaders()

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
