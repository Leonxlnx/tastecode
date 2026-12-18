import type { MouseEvent, ReactNode } from 'react'
import { FolderOpenIcon } from '../pages/NavIcons'
import { Tip } from '../Tip'
import { useCurrentChat, useSummary } from '../chat/store'
import { chatFolder } from '../chat/folder'
import { usePlaces } from '../features/sidebar/store'
import { shortPath } from '../paths'
import { folderName, NO_FOLDER } from '../places'
import { openFolder, projectOf, useWorkspace } from '../workspace'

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
  children,
}: {
  label: string
  keys?: string
  onClick: (e: MouseEvent<HTMLButtonElement>) => void
  disabled?: boolean
  pressed?: boolean
  className?: string
  children: ReactNode
}) {
  const className = classNameIn ?? ''
  return (
    <button
      className={`nd-top__icon yl-tool ${className}`}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
      <Tip label={label} {...(keys ? { keys } : {})} end />
    </button>
  )
}

export function Empty({
  title,
  detail,
  action,
}: {
  title: string
  detail?: ReactNode
  action?: { label: string; icon?: ReactNode; onClick: () => void }
}) {
  return (
    <div className="yl-empty">
      <p className="yl-empty__title">{title}</p>
      {detail && <p className="yl-empty__detail">{detail}</p>}
      {action && (
        <button className="yl-button" onClick={action.onClick}>
          {action.icon}
          {action.label}
        </button>
      )}
    </div>
  )
}

export function useFolder(): {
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
  const summary = useSummary(current)
  const places = usePlaces()
  const goneAt = (path: string | null) =>
    path !== null && !!places?.some((one) => one.gone === true && one.path === path)
  if (summary) {
    // A chat in its own checkout works there: its files, changes and terminals are in it.
    const path = chatFolder(summary)
    return {
      path,
      name: summary.cwd ? folderName(summary.cwd) : 'No folder',
      display: summary.checkout
        ? shortPath(summary.checkout)
        : summary.cwd
          ? shortPath(summary.cwd)
          : path
            ? "This chat's own folder"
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
