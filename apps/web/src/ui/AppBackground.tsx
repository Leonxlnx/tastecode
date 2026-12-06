import { lazy, memo, Suspense, useEffect, useSyncExternalStore } from 'react'
import {
  isWindowTranslucent,
  readAppBackground,
  requestWindowMaterialSupport,
  subscribeAppBackground,
  windowMaterialSupport,
} from '../app-background.js'

const AppBackgroundLayer = lazy(() =>
  import('./AppBackgroundLayer.js').then((module) => ({ default: module.AppBackgroundLayer })),
)

/**
 * Settings › Appearance › Window background, applied to the window. When
 * translucent is off and Style is None it renders nothing, loads nothing and
 * asks the desktop shell nothing. Memoised with one rarely changing prop, so
 * the shell re-rendering on a streamed delta never reaches it. `covered`:
 * Settings is open over the window.
 */
export const AppBackground = memo(function AppBackground(props: { covered?: boolean | undefined }) {
  const background = useSyncExternalStore(
    subscribeAppBackground,
    readAppBackground,
    readAppBackground,
  )
  const support = useSyncExternalStore(
    subscribeAppBackground,
    windowMaterialSupport,
    windowMaterialSupport,
  )
  const translucent = isWindowTranslucent(background)
  useEffect(() => {
    if (translucent) void requestWindowMaterialSupport()
  }, [translucent])

  if (background.mode === 'none') {
    if (!background.translucent) return null
    // Where the OS cannot draw behind the window, keep the window solid.
    if (support === undefined || support === 'none') return null
  }
  return (
    <Suspense fallback={null}>
      <AppBackgroundLayer background={background} covered={props.covered} />
    </Suspense>
  )
})
