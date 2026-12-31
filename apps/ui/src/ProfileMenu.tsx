/**
 * The profile dropdown, hanging from the account switcher in the sidebar's top bar, its
 * icons in a column under the switcher's avatar: a white card with big round corners
 * resting on a grey tray. Its rows are built like the sidebar's. Nothing opens to the
 * side; rows with a chevron open downwards in place.
 *
 * The card: your picture and name, with the settings button beside the name (its hint
 * shows the shortcut), then usage, a row per AI account (its plan, its tightest limit)
 * that opens to show each limit's bar and when it resets. The tray under it: Keyboard
 * shortcuts, and Help, which opens to its own items.
 *
 * Focus stays on the sheet and a highlight sits on the row you're on (by pointer or
 * keys), as in the lab's dropdown; the settings button lights itself. Keys: ↑ ↓ Home End
 * move, → opens a row and ← closes it (or goes back to the row that opened it), Enter
 * picks ("Use this account" is a row too), Escape or Tab closes the menu. It also closes on
 * a click elsewhere or the window losing focus or resizing. Styles: desktop.css.
 *
 * The usage is real: every signed-in account of every agent (agents.ts), the one each
 * agent is using first; with nobody signed in, one row that opens Settings to connect.
 * The gear opens Settings. Help's rows open the public pages or the feedback sheet (help.ts).
 */
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import {
  chooseAccount,
  logoFor,
  planName,
  readLimits,
  shortNameOf,
  tightest,
  useAgents,
  useNow,
} from './agents'
import { signInPage } from './settings/signInPage'
import { openLink } from './chat/store'
import { accountCanReadLimits, lastReset } from './engine/agents/limits'
import { helpLinkOf, helpRows } from './help'
import { faceOf, shownName, useMe } from './me'
import { useKeys } from './features/shortcuts/keys'
import { HelpIcon, KeyboardIcon, PlusIcon, ProfileIcon, SettingsIcon } from './icons'
import { CheckIcon, ChevronIcon } from './pages/NavIcons'
import { Tip } from './Tip'
import { light } from './menu'
import { useShortcutCloses } from './menuKeys'
import { toneOf } from './logo-tones'
import { profilePick, profileRows } from './features/entries'
import { useCanSendFeedback } from './features/feedback/feedback'
import { LimitBars } from './features/usage/LimitBar'
import { showLimit, useLimitDisplay } from './features/usage/limitDisplay'

const MAC = navigator.userAgent.includes('Mac')
const EXIT_MS = 100
/** Before an account's key: the row that puts new chats on it. */
const USE = 'use:'
/** At least this wide; an agent with a long name and plan makes it wider (.yl-who). "Ctrl /" is
    wider than "⌘/", so on Windows and Linux it is a little more. */
export const menuWidth = (mac: boolean) => (mac ? 216 : 232)
const WIDTH = menuWidth(MAC)
const ICON_MID = 4 + 10 + 8

function Logo({ src }: { src: string }) {
  const image = `url("${src}")`
  return (
    <span
      className="yl-logo"
      data-tone={toneOf(src)}
      style={{ maskImage: image, WebkitMaskImage: image }}
    />
  )
}

export function ProfileMenu({
  open,
  anchor,
  onClose,
  onSettings,
  onProfile,
}: {
  open: boolean
  anchor: RefObject<HTMLElement | null>
  onClose: (returnFocus: boolean) => void
  onSettings: (section?: string) => void
  onProfile: () => void
}) {
  const id = useId()
  const me = useMe()
  const { agents } = useAgents()
  const display = useLimitDisplay()
  const now = useNow()
  const keys = useKeys()
  const feedback = useCanSendFeedback()
  const usage = agents.flatMap((agent) => {
    const signedIn = agent.accounts.filter((account) => account.signedIn)
    return signedIn
      .sort((a, b) => Number(b.id === agent.active) - Number(a.id === agent.active))
      .map((account) => ({
        key: `${agent.id}:${account.id}`,
        agent,
        account,
        name: signedIn.length > 1 ? shortNameOf(agent, account) : agent.name,
      }))
  })
  const [shown, setShown] = useState(open)
  const [closing, setClosing] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const [place, setPlace] = useState({ left: 0, top: 0, minWidth: 0 })
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [active, setActive] = useState<string | null>(null)
  const sheet = useRef<HTMLDivElement>(null)
  const cardLight = useRef<HTMLSpanElement>(null)
  const trayLight = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (open) {
      setShown(true)
      setClosing(false)
      setExpanded({})
      setActive(null)
      return
    }
    setClosing(true)
    const fade = window.setTimeout(() => {
      setShown(false)
      setClosing(false)
    }, EXIT_MS)
    return () => window.clearTimeout(fade)
  }, [open])

  useLayoutEffect(() => {
    if (!shown) return
    const switcher = anchor.current
    if (!switcher) return
    setHost(switcher.closest<HTMLElement>('.nd'))
    const box = switcher.getBoundingClientRect()
    const face = switcher.querySelector('.nd-workspace__avatar')?.getBoundingClientRect()
    const left = face ? face.left + face.width / 2 - ICON_MID : box.left
    setPlace({
      left: Math.max(4, Math.round(left)),
      top: Math.round(box.bottom + 4),
      minWidth: WIDTH,
    })
  }, [shown, anchor])

  useEffect(() => {
    if (open && shown && host) sheet.current?.focus({ preventScroll: true })
  }, [open, shown, host])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (sheet.current?.contains(target) || anchor.current?.contains(target)) return
      onClose(false)
    }
    const dismiss = () => onClose(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [open, anchor, onClose])
  useShortcutCloses(open, sheet, anchor, () => onClose(false))

  const rowEl = (key: string | null) =>
    key === null ? null : (sheet.current?.querySelector<HTMLElement>(`[data-row="${key}"]`) ?? null)

  useLayoutEffect(() => {
    const row = rowEl(active)
    const lit = row?.classList.contains('yl-dd__item') ? row : null
    light(cardLight.current, lit?.closest('.yl-dd__card') ? lit : null)
    light(trayLight.current, lit?.closest('.yl-dd__tray') ? lit : null)
  })

  const reachable = () =>
    [...(sheet.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
      .filter((row) => !row.closest('.yl-acc:not([data-open])'))
      .map((row) => row.dataset['row'] ?? '')

  const toggle = (key: string, to = !expanded[key]) => {
    setExpanded((all) => ({ ...all, [key]: to }))
    // A row that opens shows its account's limits: request a non-forced visible read
    // (the server serves fresh cached values within its interval and fills missing/stale rows).
    const row = to && !expanded[key] ? usage.find((one) => one.key === key) : undefined
    if (row && accountCanReadLimits(row.agent, row.account))
      readLimits(row.agent.id, row.account.id)
  }

  // And again once a window of an open row has started over.
  const resets = useRef(new Map<string, number>())
  useEffect(() => {
    for (const { key, agent, account } of usage) {
      const reset = lastReset(account, now)
      const before = resets.current.get(key) ?? 0
      resets.current.set(key, reset)
      if (open && reset > before && expanded[key] && accountCanReadLimits(agent, account))
        readLimits(agent.id, account.id)
    }
  })

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = reachable()
    const at = active === null ? -1 : keys.indexOf(active)
    const go = (index: number) => setActive(keys[(index + keys.length) % keys.length] ?? null)
    const current = rowEl(active)
    const opens = current?.dataset['toggle'] !== undefined
    const owner = current?.dataset['in']
    let handled = true
    if (e.key === 'ArrowDown') go(at < 0 ? 0 : at + 1)
    else if (e.key === 'ArrowUp') go(at < 0 ? keys.length - 1 : at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(keys.length - 1)
    else if (e.key === 'ArrowRight' && active !== null && opens) toggle(active, true)
    else if (e.key === 'ArrowLeft' && active !== null && opens) toggle(active, false)
    else if (e.key === 'ArrowLeft' && owner) setActive(owner)
    else if ((e.key === 'Enter' || e.key === ' ') && active !== null) {
      const use = usage.find((one) => active === `${USE}${one.key}`)
      if (opens) toggle(active)
      else if (use) {
        // The row goes once its account is the one in use: back to the account.
        chooseAccount(use.agent.id, use.account.id)
        setActive(use.key)
      } else if (active === 'settings' || active === 'connect' || active === 'shortcuts') {
        onClose(false)
        onSettings(
          active === 'shortcuts'
            ? 'shortcuts'
            : active === 'connect'
              ? signInPage(agents)
              : undefined,
        )
      } else if (active === 'me' || active === 'profile') {
        onClose(false)
        onProfile()
      } else if (profilePick(active)) onClose(false)
      else {
        onClose(true)
        const link = helpLinkOf(active)
        if (link) openLink(link)
      }
    } else if (e.key === 'Escape' || (e.key === 'Tab' && !e.ctrlKey)) onClose(true)
    else handled = false
    if (handled) {
      e.preventDefault()
      e.stopPropagation()
    }
  }

  if (!shown || !host) return null

  const row = (
    key: string,
    content: ReactNode,
    { opens, within }: { opens?: boolean; within?: string } = {},
  ) => (
    <div
      key={key}
      id={`${id}-${key}`}
      data-row={key}
      data-toggle={opens ? '' : undefined}
      data-in={within}
      className={within ? 'yl-dd__item yl-dd__item--sub' : 'yl-dd__item'}
      role="menuitem"
      aria-expanded={opens ? Boolean(expanded[key]) : undefined}
      onPointerEnter={() => setActive(key)}
      onClick={() => {
        if (opens) return toggle(key)
        onClose(false)
        const link = helpLinkOf(key)
        if (key === 'shortcuts') onSettings('shortcuts')
        else if (key === 'profile') onProfile()
        else if (profilePick(key)) return
        else if (link) openLink(link)
      }}
    >
      {content}
      {opens && <ChevronIcon className="yl-dd__chevron" />}
    </div>
  )

  const below = (key: string, children: ReactNode) => (
    <div
      key={`${key}:below`}
      className="yl-acc"
      data-open={expanded[key] ? '' : undefined}
      inert={!expanded[key]}
    >
      <div className="yl-acc__inner">{children}</div>
    </div>
  )

  return createPortal(
    <div
      ref={sheet}
      className="yl-dd yl-who nd-menu"
      role="menu"
      aria-label="Profile"
      tabIndex={-1}
      aria-activedescendant={active === null ? undefined : `${id}-${active}`}
      data-closing={closing ? '' : undefined}
      style={place}
      onKeyDown={onKeyDown}
      onPointerLeave={() => setActive(null)}
    >
      <div className="yl-dd__card">
        <span ref={cardLight} className="yl-dd__hl" aria-hidden />

        <div className="yl-dd__profile">
          <div
            id={`${id}-me`}
            data-row="me"
            data-active={active === 'me' ? '' : undefined}
            className="yl-dd__me yl-hov"
            role="menuitem"
            aria-label={`${shownName(me)}, open your profile`}
            onPointerEnter={() => setActive('me')}
            onClick={() => {
              onClose(false)
              onProfile()
            }}
          >
            <span
              className="yl-dd__avatar"
              style={{ backgroundImage: `url(${faceOf(me)})` }}
              aria-hidden
            />
            <span className="yl-dd__name">{shownName(me)}</span>
          </div>
          <div
            id={`${id}-settings`}
            data-row="settings"
            data-active={active === 'settings' ? '' : undefined}
            className="yl-dd__gear yl-hov"
            role="menuitem"
            aria-label="Settings"
            aria-keyshortcuts={keys.aria('settings', MAC ? 'Meta+Comma' : 'Control+Comma')}
            onPointerEnter={() => setActive('settings')}
            onClick={() => {
              onClose(false)
              onSettings()
            }}
          >
            <SettingsIcon />
            <Tip label="Settings" keys={keys('settings', MAC ? '⌘,' : 'Ctrl ,')} />
          </div>
        </div>

        <div className="yl-dd__heading f-usage-heading" role="presentation">
          Usage
          {usage.some(({ account }) => account.limits.length > 0) && (
            <span>{display === 'remaining' ? 'Remaining' : 'Used'}</span>
          )}
        </div>

        {usage.length === 0 && (
          <div
            id={`${id}-connect`}
            data-row="connect"
            className="yl-dd__item"
            role="menuitem"
            onPointerEnter={() => setActive('connect')}
            onClick={() => {
              onClose(false)
              // TasteCode's: where the agents are connected, not the section last shown.
              onSettings(signInPage(agents))
            }}
          >
            <span className="yl-dd__icon">
              <PlusIcon />
            </span>
            <span className="yl-dd__label">Connect your agents</span>
          </div>
        )}
        {usage.map(({ key, agent, account, name }) => {
          const limit = tightest(account)
          const peak = limit && showLimit(limit, display)
          // An agent that reports no plan limits has nothing to open.
          const opens = agent.can?.limits !== false
          const use = `${USE}${key}`
          return [
            row(
              key,
              <>
                <span className="yl-dd__icon">
                  <Logo src={logoFor(agent)} />
                </span>
                <span className="yl-dd__label yl-dd__who">
                  <span className="yl-dd__who-name">{name}</span>
                  {account.id === agent.active &&
                    usage.filter((one) => one.agent === agent).length > 1 && (
                      <span className="yl-dd__inuse" aria-label="In use" />
                    )}
                  {account.plan && <span className="yl-dd__plan">{planName(account.plan)}</span>}
                </span>
                {peak && (
                  <span
                    className="yl-dd__end"
                    data-high={peak.high ? '' : undefined}
                    title={peak.text}
                  >
                    {peak.percent}%<span className="yl-sr"> {display}</span>
                  </span>
                )}
              </>,
              { opens },
            ),
            opens &&
              below(
                key,
                <div className="yl-usage">
                  <LimitBars name={name} limits={account.limits} display={display} now={now} />
                  {account.limits.length === 0 && (
                    <div className="yl-limit__resets">
                      {account.metered ? 'Billed by use: no plan limits.' : 'Limits not read yet.'}
                    </div>
                  )}
                  {account.id === agent.active ? (
                    <span className="yl-usage__use" data-on="">
                      <CheckIcon size={12} />
                      In use for new chats
                    </span>
                  ) : (
                    <button
                      type="button"
                      id={`${id}-${use}`}
                      data-row={use}
                      data-in={key}
                      data-active={active === use ? '' : undefined}
                      className="yl-usage__use yl-np__btn yl-hov"
                      role="menuitem"
                      tabIndex={-1}
                      onPointerEnter={() => setActive(use)}
                      // The keys stay with the menu: this button goes once it's pressed.
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => chooseAccount(agent.id, account.id)}
                    >
                      Use this account
                    </button>
                  )}
                </div>,
              ),
          ]
        })}
        {profileRows(row)}
      </div>

      <div className="yl-dd__tray">
        <span ref={trayLight} className="yl-dd__hl" aria-hidden />
        {row(
          'profile',
          <>
            <span className="yl-dd__icon">
              <ProfileIcon />
            </span>
            <span className="yl-dd__label">Profile</span>
          </>,
        )}
        {row(
          'shortcuts',
          <>
            <span className="yl-dd__icon">
              <KeyboardIcon />
            </span>
            <span className="yl-dd__label">Keyboard shortcuts</span>
            <span className="yl-dd__end">{keys('shortcuts', MAC ? '⌘/' : 'Ctrl /')}</span>
          </>,
        )}
        {row(
          'help',
          <>
            <span className="yl-dd__icon">
              <HelpIcon />
            </span>
            <span className="yl-dd__label">Help</span>
          </>,
          { opens: true },
        )}
        {below(
          'help',
          helpRows(feedback).map(({ label, key }) =>
            row(key, <span className="yl-dd__label">{label}</span>, { within: 'help' }),
          ),
        )}
      </div>
    </div>,
    host,
  )
}
