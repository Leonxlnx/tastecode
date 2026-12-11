import { useEffect, useState, type ReactNode } from 'react'

const frame = window.yolren?.frame
const SHOWN = window.yolren?.platform === 'win32' || window.yolren?.platform === 'linux'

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
