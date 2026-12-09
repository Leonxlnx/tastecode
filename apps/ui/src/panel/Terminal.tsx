/**
 * Terminal: shells in the project's folder (or your home folder for an example project),
 * each a tab under the header when there's more than one. + opens another; a tab's cross
 * closes it, and the others glide over (flip.ts). The first opens as the tool comes up.
 * Loaded lazily (RightPanel.tsx), with xterm.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { play, snapshot, type Snapshot } from '../flip'
import { shellName } from '../host'
import { PlusIcon } from '../icons'
import { CloseIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { Terminal } from '../Terminal'
import { Empty, PaneHead, Tool, useFolder } from './parts'

type Session = { id: string; n: number; cwd: string | null; place: string; exited?: number }

let made = 0
const nextMade = () => ++made

export function TerminalPane({ active }: PaneProps) {
  const folder = useFolder()
  const [sessions, setSessions] = useState<Session[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [started, setStarted] = useState(false)
  const tabs = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)

  const glide = () => {
    if (tabs.current) flipFrom.current = snapshot(tabs.current)
  }

  const open = () => {
    glide()
    const session: Session = {
      id: `term-${nextMade()}`,
      n: made,
      cwd: folder.path,
      place: folder.path ? folder.display : '~',
    }
    setSessions((all) => [...all, session])
    setCurrent(session.id)
  }

  const close = (id: string) => {
    glide()
    const at = sessions.findIndex((one) => one.id === id)
    const rest = sessions.filter((one) => one.id !== id)
    setSessions(rest)
    if (current === id) setCurrent(rest[Math.min(at, rest.length - 1)]?.id ?? null)
  }

  // The first shell opens as the tool first comes up.
  useEffect(() => {
    if (active && !started) {
      setStarted(true)
      open()
    }
  })

  useLayoutEffect(() => {
    if (flipFrom.current && tabs.current) play(tabs.current, flipFrom.current)
    flipFrom.current = null
  })

  const on = sessions.find((one) => one.id === current)

  return (
    <>
      <PaneHead title="Terminal" detail={on?.place}>
        <Tool label="New terminal" onClick={open}>
          <PlusIcon />
        </Tool>
      </PaneHead>
      {sessions.length > 1 && (
        <div className="yl-terms" ref={tabs} role="tablist" aria-label="Terminals">
          {sessions.map((session) => (
            <div
              key={session.id}
              className="yl-term-tab"
              data-flip={session.id}
              data-current={session.id === current || undefined}
              data-exited={session.exited !== undefined || undefined}
            >
              <button
                className="yl-term-tab__name"
                role="tab"
                aria-selected={session.id === current}
                onClick={() => setCurrent(session.id)}
              >
                {shellName()} {session.n}
              </button>
              <button
                className="yl-term-tab__close"
                aria-label={`Close ${shellName()} ${session.n}`}
                onClick={() => close(session.id)}
              >
                <CloseIcon size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="yl-pane__body yl-terms__body">
        {sessions.length === 0 && started && (
          <Empty
            title="No terminal open"
            detail="Shells open in the project's folder."
            action={{ label: 'New terminal', icon: <PlusIcon />, onClick: open }}
          />
        )}
        {sessions.map((session) => (
          <div
            key={session.id}
            className="yl-term"
            data-current={session.id === current || undefined}
            inert={session.id !== current}
          >
            <Terminal
              {...(session.cwd ? { cwd: session.cwd } : {})}
              active={active && session.id === current}
              onExit={(code) =>
                setSessions((all) =>
                  all.map((one) => (one.id === session.id ? { ...one, exited: code } : one)),
                )
              }
            />
          </div>
        ))}
      </div>
    </>
  )
}
