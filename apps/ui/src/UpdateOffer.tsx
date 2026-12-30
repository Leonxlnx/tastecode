/**
 * TasteCode's update as a control offers it: where it stands, in words, and what a press does.
 * The sidebar's update row (features/sidebar/UpdateRow.tsx) is built on it; Settings › About
 * offers the same with its version (settings/About.tsx). Both follow signals.ts.
 *
 * Ready, Update restarts into the new version at once when no chat runs. While chats run it
 * asks first, in a menu hung from the control: update when they finish (it then waits, and
 * shows how many it waits for), or now, after which they go on by themselves. Where chats don't
 * do that it stops them and updates (asked again in place, as every step that ends work is). Closing the question stops nothing. A failure says why and retries.
 */
import { useEffect, useState, type RefObject } from 'react'
import { ChoiceMenu } from './ChoiceMenu'
import { LaterIcon, UpdateIcon } from './features/shell/icons'
import { StopIcon } from './icons'
import { CloseIcon } from './pages/NavIcons'
import { updates, useInstall, useUpdate } from './signals'
import { PRODUCT_NAME } from './product'
import {
  chatCount,
  goOnLabel,
  INSTALL_FAILED,
  notInstalled,
  offered,
  plainUpdateError,
  runningLabel,
  waitingLabel,
} from './updates'

export type UpdateOffer = {
  /** ready, waiting (for running chats), busy (downloading, preparing, installing) or error. */
  state: 'ready' | 'waiting' | 'busy' | 'error'
  /** Where it stands, in words. */
  text: string
  /** The same for a screen reader, with what a press does. */
  label: string
  /** What went wrong, in a sentence, while a press tries again. */
  problem: string | undefined
  /** The new version, once known. */
  version: string | undefined
  /** How far the download is, as "42%". */
  percent: string | null
  running: number
  busy: boolean
  retry: boolean
  waiting: boolean
  /** The question about running chats is open or answered (waiting): a press opens the menu. */
  asking: boolean
  menuOpen: boolean
  menuKeys: boolean
  press: (keys: boolean) => Promise<void>
  closeMenu: () => void
  updateNow: () => Promise<void>
}

/** Null while there's no news to offer. */
export function useUpdateOffer(): UpdateOffer | null {
  const update = useUpdate()
  const install = useInstall()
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

  const problem =
    update.status === 'error'
      ? plainUpdateError(update.error)
      : retry
        ? INSTALL_FAILED
        : update.status === 'ready' && update.installFailed && install.phase === 'idle' && !busy
          ? notInstalled(update)
          : undefined

  const text = retry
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
              : 'Update'
  const label = retry
    ? `Try the ${PRODUCT_NAME} update again`
    : waiting
      ? `${waitingLabel(running)}. Update options`
      : update.status === 'ready' && !busy
        ? `Update ${PRODUCT_NAME}${update.version ? ` to ${update.version}` : ''} and restart`
        : text

  const press = async (keys: boolean) => {
    if (asking) {
      setMenu((was) => ({ open: !was.open, keys }))
      return
    }
    setPending(true)
    setFailed(false)
    try {
      if (retry) updates.cancelInstall()
      // A ready update that did not install is still there: only a failed one is fetched again.
      if (update.status === 'error') await updates.check()
      else {
        await updates.requestInstall()
        // Chats run: the question hangs from the control.
        if (updates.install().phase === 'confirming') setMenu({ open: true, keys })
      }
    } catch {
      setFailed(true)
    } finally {
      setPending(false)
    }
  }

  const updateNow = async () => {
    await updates.updateNow()
    // Not done: it would stop the chats now, which this menu had not said. So it says it.
    if (['confirming', 'waiting'].includes(updates.install().phase))
      setMenu((was) => ({ ...was, open: true }))
  }

  return {
    state: retry ? 'error' : waiting ? 'waiting' : busy ? 'busy' : 'ready',
    text,
    label,
    problem,
    version: update.version,
    percent: downloading && update.progress !== undefined ? `${update.progress}%` : null,
    running,
    busy,
    retry,
    waiting,
    asking,
    menuOpen: menu.open && asking,
    menuKeys: menu.keys,
    press,
    closeMenu: () => setMenu((was) => ({ ...was, open: false })),
    updateNow,
  }
}

/** The question while chats run, hung from the control that offers the update. */
export function UpdateQuestion({
  offer,
  anchor,
}: {
  offer: UpdateOffer
  anchor: RefObject<HTMLElement | null>
}) {
  const install = useInstall()
  const { running } = offer
  const one = running === 1
  const goOn = 'goOn' in install ? install.goOn : undefined
  return (
    <ChoiceMenu
      open={offer.menuOpen}
      fromKeys={offer.menuKeys}
      anchor={anchor}
      label={runningLabel(running)}
      width={264}
      iconMid={14}
      twoLine
      choices={[
        {
          id: 'wait',
          label: one ? 'Update when it finishes' : 'Update when they finish',
          detail: `Installs by itself once ${chatCount(running)} ${one ? 'ends' : 'end'}`,
          icon: <LaterIcon />,
        },
        ...(goOn === undefined
          ? []
          : [
              {
                id: 'now',
                label: 'Update now',
                detail: goOnLabel(running, goOn),
                icon: <UpdateIcon />,
              },
            ]),
      ]}
      value={install.phase === 'waiting' ? 'wait' : ''}
      actions={[
        ...(goOn === undefined
          ? [
              {
                id: 'now',
                label: `Stop ${chatCount(running)} and update`,
                icon: <StopIcon />,
                confirm: {
                  detail: `${one ? 'Its turn ends' : 'Their turns end'} now and ${PRODUCT_NAME} restarts. Queued messages stay for after.`,
                  verb: 'Update',
                  busy: install.phase === 'stopping' ? `Stopping ${chatCount(running)}` : undefined,
                },
                onSelect: () => void offer.updateNow(),
              },
            ]
          : []),
        {
          id: 'later',
          label: install.phase === 'waiting' ? 'Install later' : 'Not now',
          icon: <CloseIcon />,
          onSelect: () => updates.cancelInstall(),
        },
      ]}
      onPick={(id) => {
        if (id === 'wait') updates.installWhenChatsFinish()
        else void offer.updateNow()
      }}
      onClose={(returnFocus) => {
        offer.closeMenu()
        // Closing the question stops nothing and puts the update off.
        if (updates.install().phase === 'confirming') updates.cancelInstall()
        if (returnFocus) anchor.current?.focus({ preventScroll: true })
      }}
    />
  )
}
