/**
 * The window's own buttons on Windows and Linux, at the top row's right end: minimise,
 * maximise (or restore) and close. The window has no native title bar there, so the page
 * draws them; macOS keeps its native ones and gets nothing from here.
 *
 * Small and quiet: thin 10px glyphs in the muted text colour, each on a 28px card that
 * only shows under the pointer (grey; red for close). The cards end on the dashboard
 * card's right edge, but each button's hit area runs the row's full height, and close's
 * on to the window's edge, so throwing the pointer into the corner of a maximised window
 * still closes it. They stay out of the tab order, like native ones. Styles: desktop.css.
 */
import { useEffect, useState, type ReactNode } from 'react'

const frame = window.yolren?.frame
const SHOWN = window.yolren?.platform === 'win32' || window.yolren?.platform === 'linux'

/** A 10px glyph of 1px lines, drawn on the pixel grid so its straight edges stay crisp. */
function Glyph({ children }: { children: ReactNode }) {
  return (
    <svg
      className="yl-wc__glyph"
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

export function WindowControls() {
  const [maximized, setMaximized] = useState(false)
  // Minimising takes the window away from under the pointer without a pointerleave, so
  // the button would come back still lit. It stays unlit until the pointer really leaves.
  const [justMinimized, setJustMinimized] = useState(false)

  useEffect(() => frame?.onMaximized(setMaximized), [])

  if (!frame || !SHOWN) return null

  return (
    <div className="yl-wc" role="group" aria-label="Window">
      <button
        className="yl-wc__btn"
        aria-label="Minimise"
        tabIndex={-1}
        data-quiet={justMinimized ? '' : undefined}
        onPointerLeave={() => setJustMinimized(false)}
        onClick={() => {
          setJustMinimized(true)
          frame.minimize()
        }}
      >
        <Glyph>
          <path d="M0.5 5.5h9" />
        </Glyph>
      </button>
      <button
        className="yl-wc__btn"
        aria-label={maximized ? 'Restore' : 'Maximise'}
        tabIndex={-1}
        onClick={() => frame.toggleMaximize()}
      >
        <Glyph>
          {maximized ? (
            <>
              <rect x="0.5" y="2.5" width="7" height="7" rx="1.5" />
              <path d="M2.5 0.5H8A1.5 1.5 0 0 1 9.5 2v5.5" />
            </>
          ) : (
            <rect x="0.5" y="0.5" width="9" height="9" rx="2" />
          )}
        </Glyph>
      </button>
      <button
        className="yl-wc__btn yl-wc__btn--close"
        aria-label="Close"
        tabIndex={-1}
        onClick={() => frame.close()}
      >
        <Glyph>
          <path d="M0.5 0.5l9 9M9.5 0.5l-9 9" />
        </Glyph>
      </button>
    </div>
  )
}
