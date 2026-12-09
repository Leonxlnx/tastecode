// First, before anything that reads the server's messages: it tells Zod not to compile its
// checks with `new Function`, which the page's content security policy doesn't allow.
import './engine/core/dev-runtime'
import './styles/tokens.css'
import './styles/desktop.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Recover } from './Recover'
import { startZoom } from './zoom'

document.documentElement.dataset['platform'] = window.yolren?.platform ?? 'web'
document.documentElement.dataset['material'] = window.yolren?.material ?? 'none'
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

startZoom()

const root = document.getElementById('root')
if (root) {
  createRoot(root).render(
    <StrictMode>
      <Recover>
        <App />
      </Recover>
    </StrictMode>,
  )
}
