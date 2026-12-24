import { useEffect, useRef, type CSSProperties } from 'react'
import { useBackdropAwake } from '../backdrop/awake'
import { useBackdrop } from '../backdrop/config'
import { useShownLook, useSliderValues, useThemeWallpaper } from './index'
import { Stage } from './stage'
import '../../styles/features/backdrop.css'

/**
 * The current theme's wallpaper behind the New chat page (home.tsx, while the person keeps no
 * background of their own): its still colour at once, then its picture or program (stage.ts).
 * `still`: one frame of it, for behind a chat; so is every one while Motion is off. `pace`: how fast
 * it moves against what its program says.
 */
export function ThemeBackdrop({ still = false, pace }: { still?: boolean; pace?: number }) {
  const host = useRef<HTMLDivElement>(null)
  const stage = useRef<Stage>(null)
  const look = useShownLook()
  const { theme, wallpaper } = useThemeWallpaper()
  const sliders = useSliderValues(theme, look)
  const cfg = useBackdrop()
  const awake = useBackdropAwake(wallpaper?.kind === 'program' && !still && !cfg.still)
  useEffect(() => {
    const made = new Stage(host.current!)
    stage.current = made
    return () => made.end()
  }, [])
  useEffect(() => stage.current?.show({ theme, look, sliders, pace }))
  useEffect(() => stage.current?.move(awake), [awake])
  if (!wallpaper) return null
  return (
    <div
      ref={host}
      className="yl-backdrop yl-backdrop--theme"
      data-kind={wallpaper.kind}
      style={
        {
          '--yl-still': wallpaper.still,
          '--yl-theme-shade': wallpaper.kind === 'colour' ? 0 : wallpaper.shade,
        } as CSSProperties
      }
      aria-hidden
    />
  )
}
