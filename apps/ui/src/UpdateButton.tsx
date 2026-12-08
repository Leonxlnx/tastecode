/**
 * TasteCode's update, offered in the sidebar's top bar beside Search, as the classic client
 * offered it beside the profile name (apps/web/src/ui/AppUpdateNotice.tsx). There only while
 * there's news: downloading (with how far), getting ready, ready to install, or failed.
 *
 * Ready, a press restarts into the new version at once when no chat runs. While chats run it
 * asks first, in a menu hung from the button: update when they finish (it then waits, and
 * shows how many it waits for), or stop them and update now (asked again in place, as every
 * step that ends work is). Closing the question stops nothing. A failure retries the check.
 *
 * Settings › About offers the same with its version (settings/About.tsx).
 */
import { useEffect, useRef, useState } from 'react'
import { ChoiceMenu } from './ChoiceMenu'
import { LaterIcon, UpdateIcon } from './features/shell/icons'
import { RefreshIcon, RunningIcon, StopIcon } from './icons'
import { CloseIcon } from './pages/NavIcons'
import { updates, useInstall, useUpdate } from './signals'
import { Tip } from './Tip'
import { PRODUCT_NAME } from './product'
import { chatCount, offered, runningLabel, waitingLabel } from './updates'
import './styles/features/shell.css'

export function UpdateButton() {
  const update = useUpdate()
  const install = useInstall()
  const button = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ open: boolean; keys: boolean }>({ open: false, keys: false })
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  const asking =
    install.phase === 'confirming' || install.phase === 'waiting' || install.phase === 'stopping'
  // The question is answered elsewhere (Settings), or the install moved on: the menu goes.
  useEffect(() => {
    if (!asking) setMenu((was) => (was.open ? { ...was, open: false } : was))
  }, [asking])

  if (!update || (!offered(update) && !asking)) return null

  const running = 'running' in install ? install.running : 0
  const downloading = update.status === 'downloading'
  const preparing = update.status === 'preparing'
  const retry =
    update.status === 'error' || failed || (install.phase === 'idle' && install.failed === true)
  const waiting = update.status === 'ready' && install.phase === 'waiting'
  const busy =
    downloading ||
    preparing ||
    pending ||
    install.phase === 'checking' ||
    install.phase === 'stopping' ||
    install.phase === 'installing'

  const tip = retry
    ? 'Try the update again'
    : downloading
      ? `Downloading update${update.progress === undefined ? '' : ` · ${update.progress}%`}`
      : preparing
        ? 'Getting the update ready'
        : install.phase === 'stopping'
          ? `Stopping ${chatCount(running)}…`
          : install.phase === 'installing'
            ? 'Restarting…'
            : waiting
              ? waitingLabel(running)
              : 'Restart to update'
  const label = retry
    ? `Try the ${PRODUCT_NAME} update again`
    : waiting
      ? `${waitingLabel(running)}. Update options`
      : update.status === 'ready' && !busy
        ? `Restart to update ${PRODUCT_NAME}${update.version ? ` to ${update.version}` : ''}`
        : tip

  const press = async (keys: boolean) => {
    if (asking) {
      setMenu((was) => ({ open: !was.open, keys }))
      return
    }
    setPending(true)
    setFailed(false)
    try {
      if (retry) {
        updates.cancelInstall()
        await updates.check()
      } else {
        await updates.requestInstall()
        // Chats run: the question hangs from here.
        if (updates.install().phase === 'confirming') setMenu({ open: true, keys })
      }
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  const percent = downloading && update.progress !== undefined ? `${update.progress}%` : null
  return (
    <>
      <button
        ref={button}
        className="nd-top__icon f-shell-update"
        data-state={retry ? 'error' : waiting ? 'waiting' : busy ? 'busy' : 'ready'}
        data-wide={percent !== null || waiting || undefined}
        aria-label={label}
        aria-busy={busy}
        aria-haspopup={asking ? 'dialog' : undefined}
        aria-expanded={asking ? menu.open : undefined}
        disabled={busy && !asking}
        onClick={(e) => void press(e.detail === 0)}
      >
        {busy && !waiting ? (
          <RunningIcon kind="chase" />
        ) : retry ? (
          <RefreshIcon />
        ) : waiting ? (
          <LaterIcon />
        ) : (
          <UpdateIcon />
        )}
        {percent !== null && <span className="f-shell-update__count">{percent}</span>}
        {waiting && <span className="f-shell-update__count">{running}</span>}
        {/* Not over its own menu. */}
        {!(menu.open && asking) && <Tip label={tip} />}
      </button>
      <ChoiceMenu
        open={menu.open && asking}
        fromKeys={menu.keys}
        anchor={button}
        label={runningLabel(running)}
        width={264}
        iconMid={14}
        twoLine
        choices={[
          {
            id: 'wait',
            label: 'Update when they finish',
            detail: `Installs by itself once ${chatCount(running)} ${running === 1 ? 'ends' : 'end'}`,
            icon: <LaterIcon />,
          },
        ]}
        value={install.phase === 'waiting' ? 'wait' : ''}
        actions={[
          {
            id: 'now',
            label: `Stop ${chatCount(running)} and update…`,
            icon: <StopIcon />,
            confirm: {
              detail: `Their turns end now and ${PRODUCT_NAME} restarts. Queued messages stay for after.`,
              verb: 'Update',
              busy: install.phase === 'stopping' ? `Stopping ${chatCount(running)}` : undefined,
            },
            onSelect: () => void updates.stopChatsAndInstall(),
          },
          {
            id: 'later',
            label: install.phase === 'waiting' ? 'Install later' : 'Not now',
            icon: <CloseIcon />,
            onSelect: () => updates.cancelInstall(),
          },
        ]}
        onPick={(id) => {
          if (id === 'wait') updates.installWhenChatsFinish()
        }}
        onClose={(returnFocus) => {
          setMenu((was) => ({ ...was, open: false }))
          // Closing the question stops nothing and puts the update off.
          if (updates.install().phase === 'confirming') updates.cancelInstall()
          if (returnFocus) button.current?.focus({ preventScroll: true })
        }}
      />
    </>
  )
}
