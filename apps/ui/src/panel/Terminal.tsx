import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProjectScript } from '@yolren/contracts'
import { play, snapshot, type Snapshot } from '../flip'
import { ChoiceMenu } from '../ChoiceMenu'
import { useSummary } from '../chat/store'
import { host, shellName } from '../host'
import { PlayIcon, PlusIcon, RefreshIcon, StopIcon, TerminalIcon } from '../icons'
import { CloseIcon } from '../pages/NavIcons'
import type { PaneProps } from '../RightPanel'
import { Terminal } from '../Terminal'
import { Empty, PaneHead, Tool, useFolder } from './parts'
import { takeAsked, useAsked, useScripts } from './scripts'

type Session = {
  id: string
  n: number
  cwd: string | null
  place: string
  /** Its id in the host; a script that runs again has a new one. */
  pty: string
  /** The script it runs in place of a shell, which it is named after. */
  script?: ProjectScript
  exited?: number
  /** A shell that ended before it came up is started once more by itself, not for ever. */
  retried?: true
  /** The shell in it now is that one: whether the one before it had the typing. */
  tookOver?: { typing: boolean }
}

const nameOf = ({ script, n }: Session) => script?.name ?? `${shellName()} ${n}`

let made = 0
const nextMade = () => ++made

/** From how many scripts on the menu has a search. */
const SEARCH_AFTER = 9

export function TerminalPane({ active, chat, chosen = true }: PaneProps) {
  const folder = useFolder(chat)
  // A shell stays in the folder it starts in. Beside a chat the list has not brought yet (after
  // a restart), that folder is not known: until it is, none is opened.
  const summary = useSummary(chat ?? null)
  const waiting = host.available && !!chat && !summary
  const [sessions, setSessions] = useState<Session[]>([])
  const [current, setCurrent] = useState<string | null>(null)
  const [started, setStarted] = useState(false)
  /** The terminal gone to in here since the pane came up: that one takes the typing, also where
      the pane itself came with its chat and leaves it to the message box. */
  const [goneTo, setGoneTo] = useState<string | null>(null)
  if (!active && goneTo !== null) setGoneTo(null)
  const tabs = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)

  const glide = () => {
    if (tabs.current) flipFrom.current = snapshot(tabs.current)
  }

  const turnTo = (id: string) => {
    setCurrent(id)
    setGoneTo(id)
  }

  const start = (script?: ProjectScript) => {
    glide()
    const session: Session = {
      id: `term-${nextMade()}`,
      n: made,
      cwd: folder.path,
      place: folder.path ? folder.display : '~',
      pty: crypto.randomUUID(),
      ...(script ? { script } : {}),
    }
    setSessions((all) => [...all, session])
    setCurrent(session.id)
    return session.id
  }
  const open = (script?: ProjectScript) => setGoneTo(start(script))

  /** A script's own terminal: brought forward while it runs, else it starts there again. */
  const run = (script: ProjectScript) => {
    const own = sessions.find((one) => one.script?.run === script.run && one.cwd === folder.path)
    if (!own) return open(script)
    turnTo(own.id)
    if (own.exited !== undefined) again(own.id)
  }

  const again = (id: string) => {
    setSessions((all) =>
      all.map((one) => {
        if (one.id !== id) return one
        const { exited: _exited, tookOver: _tookOver, ...rest } = one
        return { ...rest, pty: crypto.randomUUID() }
      }),
    )
    setGoneTo(id)
  }

  const ended = (id: string, code: number, mute: boolean, typing: boolean) =>
    setSessions((all) =>
      all.map((one) => {
        if (one.id !== id) return one
        // Seen once after a start of the app, on a computer with too much to do.
        if (mute && !one.script && !one.retried)
          return { ...one, pty: crypto.randomUUID(), retried: true, tookOver: { typing } }
        return { ...one, exited: code }
      }),
    )

  const close = (id: string) => {
    glide()
    const at = sessions.findIndex((one) => one.id === id)
    const rest = sessions.filter((one) => one.id !== id)
    setSessions(rest)
    if (current !== id) return
    const next = rest[Math.min(at, rest.length - 1)]
    if (next) turnTo(next.id)
    else setCurrent(null)
  }

  // The palette's Run: whichever terminal is in view takes it.
  useAsked()
  useEffect(() => {
    if (!active || waiting) return
    const script = takeAsked(folder.path)
    if (!started) setStarted(true)
    if (script) run(script)
    else if (!started) start()
  })

  useLayoutEffect(() => {
    if (flipFrom.current && tabs.current) play(tabs.current, flipFrom.current)
    flipFrom.current = null
  })

  const on = sessions.find((one) => one.id === current)

  const scripts = useScripts(waiting ? null : folder.path, active)
  const running = (script: ProjectScript) =>
    sessions.some(
      (one) =>
        one.script?.run === script.run && one.cwd === folder.path && one.exited === undefined,
    )
  const [menu, setMenu] = useState<{ fromKeys: boolean } | null>(null)
  const runButton = useRef<HTMLButtonElement>(null)

  return (
    <>
      <PaneHead title="Terminal" detail={on?.place}>
        {on?.script && on.exited === undefined && (
          <Tool
            label={`Stop ${on.script.name}`}
            onClick={() => host.send({ type: 'pty.close', id: on.pty })}
          >
            <StopIcon />
          </Tool>
        )}
        {on?.exited !== undefined && (
          <Tool label={`Run ${nameOf(on)} again`} onClick={() => again(on.id)}>
            <RefreshIcon />
          </Tool>
        )}
        {scripts.length > 0 && (
          <Tool
            ref={runButton}
            label="Run a script"
            menu={menu !== null}
            onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0 })}
          >
            <PlayIcon />
          </Tool>
        )}
        <Tool label="New terminal" disabled={waiting} onClick={() => open()}>
          <PlusIcon />
        </Tool>
      </PaneHead>
      <ChoiceMenu
        open={menu !== null}
        fromKeys={menu?.fromKeys ?? false}
        anchor={runButton}
        label="Run a script"
        heading="Run"
        width={264}
        twoLine
        {...(scripts.length > SEARCH_AFTER ? { search: 'Find a script' } : {})}
        choices={scripts.map((script) => ({
          id: script.run,
          label: script.name,
          detail: script.does ?? script.run,
          icon: <TerminalIcon />,
          ...(running(script) ? { end: 'Running' } : {}),
        }))}
        value=""
        onPick={(id) => {
          setMenu(null)
          const picked = scripts.find((one) => one.run === id)
          if (picked) run(picked)
        }}
        onClose={(returnFocus) => {
          setMenu(null)
          if (returnFocus) runButton.current?.focus({ preventScroll: true })
        }}
      />
      {(sessions.length > 1 || on?.script) && (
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
                onClick={() => turnTo(session.id)}
              >
                {nameOf(session)}
              </button>
              <button
                className="yl-term-tab__close"
                aria-label={`Close ${nameOf(session)}`}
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
            action={{ label: 'New terminal', icon: <PlusIcon />, onClick: () => open() }}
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
              key={session.pty}
              id={session.pty}
              {...(session.cwd ? { cwd: session.cwd } : {})}
              {...(session.script ? { run: session.script.run } : {})}
              active={active && session.id === current}
              takesFocus={chosen || goneTo === session.id}
              tookOver={session.tookOver}
              onExit={(code, mute, typing) => ended(session.id, code, mute, typing)}
            />
          </div>
        ))}
      </div>
    </>
  )
}
