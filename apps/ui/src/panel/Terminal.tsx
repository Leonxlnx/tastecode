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
  /** It came with the pane, nobody asked for it. */
  byItself?: true
  exited?: number
  /** A shell that ended before it came up is started once more by itself, not for ever. */
  retried?: true
  /** The shell in it now is that one: whether the one before it had the typing. */
  tookOver?: { typing: boolean }
}

const nameOf = ({ script, n }: Session) => script?.name ?? `${shellName()} ${n}`
const folderKey = (path: string | null) => (path === null ? '\0' : path)

let made = 0
const nextMade = () => ++made

/** How many other folders keep a shell nobody used, so going back and forth starts none anew. */
const SPARE_SHELLS = 2

/** A key that is for the shell: not one held with others, nor Ctrl+Tab or Ctrl+1 to 9, with which
    one goes on to another tab (leftToApp in ../Terminal). */
const forShell = ({ key, code, ctrlKey, altKey }: KeyboardEvent) =>
  !['Control', 'Shift', 'Alt', 'AltGraph', 'Meta'].includes(key) &&
  // AltGr comes as Ctrl and Alt: with a digit it is a sign like { on some keyboards.
  !(ctrlKey && !altKey && /^(?:Tab|Digit[1-9])$/.test(code))

/** From how many scripts on the menu has a search. */
const SEARCH_AFTER = 9

export function TerminalPane({ active, chat, chosen = true }: PaneProps) {
  const folder = useFolder(chat)
  // A shell stays in the folder it starts in. Beside a chat the list has not brought yet (after
  // a restart), that folder is not known: until it is, none is opened.
  const summary = useSummary(chat ?? null)
  const waiting = host.available && !!chat && !summary
  const key = folderKey(folder.path)
  const [sessions, setSessions] = useState<Session[]>([])
  const [currentByFolder, setCurrentByFolder] = useState<Record<string, string | null>>({})
  const [startedFolders, setStartedFolders] = useState<Set<string>>(() => new Set())
  /** The terminal gone to in here since the pane came up: that one takes the typing, also where
      the pane itself came with its chat and leaves it to the message box. */
  const [goneTo, setGoneTo] = useState<{
    id: string
    chat: string | null | undefined
    key: string
  } | null>(null)
  if (goneTo !== null && (!active || goneTo.chat !== chat || goneTo.key !== key)) setGoneTo(null)
  /** If the person moves focus away while the chat's folder is still loading, cancel the delayed
      request to focus the terminal once its shell opens. */
  const [focusCanceled, setFocusCanceled] = useState(false)
  const [focusScope, setFocusScope] = useState({ active, chosen, chat })
  if (focusScope.active !== active || focusScope.chosen !== chosen || focusScope.chat !== chat) {
    setFocusScope({ active, chosen, chat })
    if (focusCanceled) setFocusCanceled(false)
  }
  const tabs = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const flipFrom = useRef<Snapshot | null>(null)
  /** The terminals somebody typed, pasted or pressed in. */
  const used = useRef(new Set<string>())
  /** The folders whose terminals were in view, the last one last. */
  const visited = useRef<string[]>([])

  useEffect(() => {
    if (!active || !waiting || !chosen || focusCanceled) return
    const onFocusIn = (e: FocusEvent) => {
      if (!(e.target instanceof Node) || !body.current?.contains(e.target)) setFocusCanceled(true)
    }
    document.addEventListener('focusin', onFocusIn, true)
    return () => document.removeEventListener('focusin', onFocusIn, true)
  }, [active, waiting, chosen, focusCanceled])

  const visible = waiting ? [] : sessions.filter((one) => one.cwd === folder.path)
  const rawCurrent = currentByFolder[key] ?? null
  const on = visible.find((one) => one.id === rawCurrent) ?? visible.at(-1)
  const current = on?.id ?? null
  const hasStarted = startedFolders.has(key)

  const glide = () => {
    if (tabs.current) flipFrom.current = snapshot(tabs.current)
  }

  const pick = (id: string | null) => setCurrentByFolder((all) => ({ ...all, [key]: id }))

  const turnTo = (id: string) => {
    pick(id)
    setGoneTo({ id, chat, key })
  }

  const start = (script?: ProjectScript, byItself = false) => {
    glide()
    const session: Session = {
      id: `term-${nextMade()}`,
      n: made,
      cwd: folder.path,
      place: folder.path ? folder.display : '~',
      pty: crypto.randomUUID(),
      ...(script ? { script } : {}),
      ...(byItself ? { byItself } : {}),
    }
    setSessions((all) => [...all, session])
    pick(session.id)
    setStartedFolders((was) => (was.has(key) ? was : new Set(was).add(key)))
    return session.id
  }
  const open = (script?: ProjectScript) => setGoneTo({ id: start(script), chat, key })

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
    setGoneTo({ id, chat, key })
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
    const at = visible.findIndex((one) => one.id === id)
    const rest = visible.filter((one) => one.id !== id)
    setSessions((all) => all.filter((one) => one.id !== id))
    if (current !== id) return
    const next = rest[Math.min(at, rest.length - 1)]
    if (next) turnTo(next.id)
    else pick(null)
  }

  // The palette's Run: whichever terminal is in view takes it.
  useAsked()
  useEffect(() => {
    if (!active || waiting) return
    const script = takeAsked(folder.path)
    if (!hasStarted) setStartedFolders((was) => (was.has(key) ? was : new Set(was).add(key)))
    if (script) run(script)
    else if (!hasStarted && visible.length === 0) start(undefined, true)
  })

  // Every folder gone through would keep a shell for good: the ones nobody used end, all but
  // the last few, and come anew when their folder does.
  useEffect(() => {
    if (!active || waiting || visited.current.at(-1) === key) return
    visited.current = [...visited.current.filter((one) => one !== key), key]
    const near = new Set(visited.current.slice(-1 - SPARE_SHELLS))
    const idle = sessions.filter(
      (one) =>
        one.byItself &&
        !used.current.has(one.id) &&
        !near.has(folderKey(one.cwd)) &&
        sessions.every((other) => other === one || other.cwd !== one.cwd),
    )
    if (idle.length === 0) return
    const ends = new Set(idle.map((one) => one.id))
    const left = new Set(idle.map((one) => folderKey(one.cwd)))
    setSessions((all) => all.filter((one) => !ends.has(one.id)))
    setStartedFolders((was) => new Set([...was].filter((one) => !left.has(one))))
  }, [active, waiting, key, sessions])

  useLayoutEffect(() => {
    if (flipFrom.current && tabs.current) play(tabs.current, flipFrom.current)
    flipFrom.current = null
  })

  const scripts = useScripts(waiting ? null : folder.path, active)
  const running = (script: ProjectScript) =>
    sessions.some(
      (one) =>
        one.script?.run === script.run && one.cwd === folder.path && one.exited === undefined,
    )
  const [menu, setMenu] = useState<{ fromKeys: boolean; key: string } | null>(null)
  if (menu !== null && menu.key !== key) setMenu(null)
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
            onClick={(e) => setMenu(menu ? null : { fromKeys: e.detail === 0, key })}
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
      {(visible.length > 1 || on?.script) && (
        <div className="yl-terms" ref={tabs} role="tablist" aria-label="Terminals">
          {visible.map((session) => (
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
      <div ref={body} className="yl-pane__body yl-terms__body">
        {!waiting && visible.length === 0 && hasStarted && (
          <Empty
            title="No terminal open"
            detail="Shells open in the project’s folder."
            action={{ label: 'New terminal', icon: <PlusIcon />, onClick: () => open() }}
          />
        )}
        {sessions.map((session) => (
          <div
            key={session.id}
            className="yl-term"
            data-current={session.id === current || undefined}
            inert={session.id !== current}
            onKeyDownCapture={(e) => {
              if (forShell(e.nativeEvent)) used.current.add(session.id)
            }}
            onInputCapture={() => used.current.add(session.id)}
            onPointerDownCapture={() => used.current.add(session.id)}
            onPasteCapture={() => used.current.add(session.id)}
          >
            <Terminal
              key={session.pty}
              id={session.pty}
              {...(session.cwd ? { cwd: session.cwd } : {})}
              {...(session.script ? { run: session.script.run } : {})}
              active={active && session.id === current}
              takesFocus={(chosen && !focusCanceled) || goneTo?.id === session.id}
              tookOver={session.tookOver}
              onExit={(code, mute, typing) => ended(session.id, code, mute, typing)}
              onAgain={() => again(session.id)}
            />
          </div>
        ))}
      </div>
    </>
  )
}
