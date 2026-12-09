/**
 * What the right panel's tools share: the header (its detail on the left, tools on the
 * right; no title, since the tab names the tool), a tool button with its hint, a calm empty state, and the line "open a folder"
 * for tools that need a real one. Styles: panel.css.
 */
import type { MouseEvent, ReactNode } from 'react'
import { FolderOpenIcon } from '../pages/NavIcons'
import { Tip } from '../Tip'
import { useCurrentChat, useSummary } from '../chat/store'
import { shortPath } from '../paths'
import { folderName, NO_FOLDER } from '../places'
import { openFolder, projectOf, useWorkspace } from '../workspace'

export function PaneHead({
  title,
  detail,
  children,
}: {
  /** What the tool is, for screen readers (its tab shows it). */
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

/** Header tools that come and go with what's on view: their room opens and the icons pop
    in one after another, or they shrink away and the room closes (panel.css: .yl-tfold). */
export function ToolFold({ shown, children }: { shown: boolean; children: ReactNode }) {
  return (
    <span className="yl-tfold" data-shown={shown || undefined} inert={!shown}>
      {children}
    </span>
  )
}

/** A tool in a header: an icon button with a hint under it. */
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

/** Nothing to show: a line, a quieter line, and maybe a button. */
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

/**
 * The folder the panel's Changes, Files and Terminal show: the chat's on the card when a
 * chat is up (its own folder, or for a chat with no folder the one Yolren keeps for it),
 * else the chat box's project on New chat.
 */
export function useFolder(): {
  path: string | null
  name: string
  display: string
  none: boolean
  /** The folder is a chat's, not the chat box's project. */
  chat: boolean
} {
  const workspace = useWorkspace()
  const current = useCurrentChat()
  const summary = useSummary(current)
  if (summary) {
    const path = summary.cwd || summary.work || null
    return {
      path,
      name: summary.cwd ? folderName(summary.cwd) : 'No folder',
      // A folderless chat's own folder is named for what it is, not by its long path
      // (~/.yolren/work/<the chat's id>).
      display: summary.cwd ? shortPath(summary.cwd) : path ? "This chat's own folder" : '',
      none: !path,
      chat: true,
    }
  }
  const project = projectOf(workspace)
  return {
    path: project.opened ? project.id : null,
    name: project.name,
    display: project.path,
    none: project === NO_FOLDER,
    chat: false,
  }
}

/** For an example project, or No folder: there's no folder to read, so open one. */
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

/** Bytes for people: 912 B, 14 KB, 2.4 MB. */
export function bytes(size: number) {
  if (size < 1000) return `${size} B`
  if (size < 1_000_000) return `${Math.round(size / 1000)} KB`
  return `${(size / 1_000_000).toFixed(1)} MB`
}
