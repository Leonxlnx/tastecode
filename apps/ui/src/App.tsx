import { lazy, Suspense } from 'react'
import { NewDesign } from './pages/NewDesign'
import { SideChatWindow } from './SideChatWindow'
import { isSetupWindow } from './windowKind'

const SetupWindow = lazy(() =>
  import('./features/onboard/SetupWindow').then((m) => ({ default: m.SetupWindow })),
)

export function App() {
  if (isSetupWindow())
    return (
      <Suspense fallback={null}>
        <SetupWindow />
      </Suspense>
    )
  return location.hash.startsWith('#side-chat') ? <SideChatWindow /> : <NewDesign />
}
