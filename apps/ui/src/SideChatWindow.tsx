/**
 * The side chat in a small window of its own, popped out of the right panel (main's popOut,
 * at `#side-chat`). The side chat's header is the window's top row, beside the window
 * buttons, and the thread rests in a white card under it, as the dashboard card does in the
 * main window. Its header holds Pin (above other apps' windows) and Back to the panel
 * (SideChat.tsx). On Windows and Linux the window buttons the page draws (WindowControls)
 * end the row, as in the main window.
 */
import { useEffect } from 'react'
import './styles/new-design.css'
import './styles/panel.css'
import './styles/chat.css'
import { SideChatPane } from './panel/SideChat'
import { WindowControls } from './WindowControls'
import { ImagePeek } from './ImagePeek'

export function SideChatWindow() {
  useEffect(() => {
    document.title = 'Side chat'
  }, [])
  return (
    <div className="nd yl-sidewin">
      <SideChatPane active windowed />
      <WindowControls />
      <ImagePeek />
    </div>
  )
}
