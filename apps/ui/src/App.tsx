import { lazy, Suspense } from 'react'
import { BackdropLayer } from './features/backdrop/Backdrop'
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
  if (location.hash.startsWith('#side-chat')) return <SideChatWindow />
  return (
    <>
      <BackdropLayer />
      <NewDesign />
    </>
  )
}
