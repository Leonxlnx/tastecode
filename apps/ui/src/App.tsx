import { NewDesign } from './pages/NewDesign'
import { SideChatWindow } from './SideChatWindow'

/** The main window, or the side chat popped out into a window of its own. */
export function App() {
  return location.hash.startsWith('#side-chat') ? <SideChatWindow /> : <NewDesign />
}
