import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
  type Ref,
} from 'react'
import { FolderOpenIcon } from '../pages/NavIcons'
import { Tip } from '../Tip'
import { useCurrentChat, useSummary } from '../chat/store'
import { chatFolder } from '../chat/folder'
import { useGoneFolders } from '../features/sidebar/gone'
import { shortPath } from '../paths'
import { NO_FOLDER } from '../places'
import { openFolder, placeName, projectOf, useWorkspace } from '../workspace'

export function PaneHead({
  title,
  detail,
  children,
}: {
  title: string
  detail?: ReactNode
  children?: ReactNode
}) {
  if (detail == null && !children) return null
  return (
    <header className="yl-pane__head" aria-label={title}>
      {detail != null && <span className="yl-pane__detail">{detail}</span>}
      <div className="yl-pane__tools">{children}</div>
    </header>
  )
}

/**
 * A folder's path in a header that may be narrower than it: whole where it fits; else the
 * folders after the first are dropped from the front, whole, behind an ellipsis
 * (`E:\…\site\web-app`), down to the last name alone. Never cut inside a name. The full path
 * is its tooltip.
 */
export function FittedPath({ path }: { path: string }) {
  const el = useRef<HTMLSpanElement>(null)
  // How many folders are dropped, for the path it was worked out for (another path starts whole).
  const [fit, setFit] = useState({ path, drop: 0 })
  const drop = fit.path === path ? fit.drop : 0
  const setDrop = (next: number) => setFit({ path, drop: next })
  const sep = path.includes('\\') ? '\\' : '/'
  const parts = path.split(/[\\/]/)
  // parts[0] is the drive, `~` or '' (a path from the root); the last one is the folder's name.
  const most = Math.max(0, parts.length - 2)
  const shown =
    drop === 0
      ? path
      : drop > most
        ? parts.at(-1)!
        : [parts[0], '…', ...parts.slice(1 + drop)].join(sep)

  useLayoutEffect(() => {
    const span = el.current
    if (span && drop <= most && span.scrollWidth > span.clientWidth) setDrop(drop + 1)
  })
  useEffect(() => {
    const span = el.current
    if (!span || typeof ResizeObserver === 'undefined') return
    let width = span.clientWidth
    const watch = new ResizeObserver(() => {
      if (span.clientWidth === width) return
      width = span.clientWidth
      setFit((now) => ({ ...now, drop: 0 }))
    })
    watch.observe(span)
    return () => watch.disconnect()
  }, [])

  return (
    <span ref={el} className="yl-pane__path" title={path}>
      {shown}
    </span>
  )
}

export function ToolFold({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <span className="yl-tfold" data-shown={shown || undefined} inert={!shown}>
      {children}
    </span>
  )
}

export function Tool({
  label,
  keys,
  onClick,
  disabled,
  pressed,
  className: classNameIn,
  ref,
  menu,
  onMouseDown,
  children,
}: {
  label: string
  keys?: string
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  onMouseDown?: (e: MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  pressed?: boolean
  className?: string
  ref?: Ref<HTMLButtonElement>
  /** It opens a menu: whether that is open. */
  menu?: boolean
  children: ReactNode
}) {
  const className = classNameIn ?? ''
  return (
    <button
      ref={ref}
      className={`nd-top__icon yl-tool ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      {...(menu === undefined ? {} : { 'aria-haspopup': 'listbox', 'aria-expanded': menu })}
      disabled={disabled}
      onMouseDown={onMouseDown}
      onClick={onClick}
    >
      {children}
      {/* The hint would sit over the open menu. */}
      {!menu && <Tip label={label} {...(keys ? { keys } : {})} end />}
    </button>
  )
}

export function Empty({
  title,
  detail,
  action,
  flip,
}: {
  title: string
  detail?: ReactNode
  /** Its key in a list whose rows glide (flip.ts), to come and go with them. */
  flip?: string
  action?: { label: string; icon?: ReactNode; onClick: () => void }
}) {
  return (
    <div className="yl-empty" data-flip={flip}>
      <p className="yl-empty__title">{title}</p>
      {detail && <p className="yl-empty__detail">{detail}</p>}
      {action && (
        <button className="yl-button yl-hov" onClick={action.onClick}>
          {action.icon}
          {action.label}
        </button>
      )}
    </div>
  )
}

/** Where a pane works: the folder of `of`, the chat it stands beside (null: no chat, so the chat
    box's project), or, without one named, of the chat in front. */
export function useFolder(of?: string | null): {
  path: string | null
  name: string
  display: string
  none: boolean
  chat: boolean
  /** The folder is a project's folder that is gone (moved or deleted) as the server last looked. */
  gone: boolean
} {
  const workspace = useWorkspace()
  const current = useCurrentChat()
  const summary = useSummary(of === undefined ? current : of)
  const goneFolders = useGoneFolders()
  const goneAt = (path: string | null) => path !== null && goneFolders.has(path)
  if (summary) {
    // A chat in its own checkout works there: its files, changes and terminals are in it.
    const path = chatFolder(summary)
    return {
      path,
      name: placeName(summary.cwd),
      display: summary.checkout
        ? shortPath(summary.checkout)
        : summary.cwd
          ? shortPath(summary.cwd)
          : path
            ? 'This chat’s own folder'
            : '',
      none: !path,
      chat: true,
      gone: goneAt(path),
    }
  }
  const project = projectOf(workspace)
  return {
    path: project.opened ? project.id : null,
    name: project.name,
    display: project.path,
    none: project === NO_FOLDER,
    chat: false,
    gone: goneAt(project.opened ? project.id : null),
  }
}

export function NoFolder({ what }: { what: string }) {
  const { name, none, chat } = useFolder()
  if (chat)
    return (
      <Empty
        title={`No ${what} yet`}
        detail="This chat has no folder. Once its agent makes something, it shows here."
      />
    )
  return (
    <Empty
      title={`Open a folder to see its ${what}`}
      detail={
        none
          ? 'The chat box is on No folder. Pick a project there, or open one.'
          : `${name} is an example project, with nothing on disk.`
      }
      action={{ label: 'Open folder…', icon: <FolderOpenIcon />, onClick: () => void openFolder() }}
    />
  )
}

export function bytes(size: number) {
  if (size < 1000) return `${size} B`
  if (size < 1_000_000) return `${Math.round(size / 1000)} KB`
  return `${(size / 1_000_000).toFixed(1)} MB`
}
