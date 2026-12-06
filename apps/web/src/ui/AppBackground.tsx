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
 * Settings › Appearance › Window background, applied to the window. With
 * Style None the window shows its own dither field (app-background-field.ts),
 * over the OS backdrop when translucent and over ink otherwise; with
 * translucency off it asks the desktop shell nothing. Memoised with one rarely changing prop, so
 * the shell re-rendering on a streamed delta never reaches it. `covered`:
 * Settings is open over the window.
 */
export const AppBackground = memo(function AppBackground(props: {
  covered?: boolean | undefined
  /** The empty new-chat page is showing (see AppBackgroundLayer). */
  home?: boolean | undefined
}) {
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

  // Until the desktop shell says what the OS can draw, a translucent window
  // paints nothing, so it never shows the solid look for a frame first.
  if (background.mode === 'none' && background.translucent && support === undefined) return null
  return (
    <Suspense fallback={null}>
      <AppBackgroundLayer
        background={background}
        covered={props.covered}
        home={props.home}
        // Where the OS cannot draw behind the window, keep the window solid.
        material={support !== undefined && support !== 'none'}
      />
    </Suspense>
  )
})
