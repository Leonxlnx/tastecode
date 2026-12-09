import { useEffect } from 'react'
import './styles/new-design.css'
import './styles/panel.css'
import './styles/chat.css'
import { SideChatPane } from './panel/SideChat'
import { WindowControls } from './WindowControls'

export function SideChatWindow() {
  useEffect(() => {
    document.title = 'Side chat'
  }, [])
  return (
    <div className="nd yl-sidewin">
      <SideChatPane active windowed />
      <WindowControls />
    </div>
  )
}
