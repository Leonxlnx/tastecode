import { NewDesign } from './pages/NewDesign'
import { SideChatWindow } from './SideChatWindow'

export function App() {
  return location.hash.startsWith('#side-chat') ? <SideChatWindow /> : <NewDesign />
}
