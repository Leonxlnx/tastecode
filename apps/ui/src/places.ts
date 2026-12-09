/**
 * Where and how a chat runs, for the chat box and its menus (ChoiceMenu.tsx): the projects
 * (each with its path and branches), the workspaces (your own checkout, or a worktree of
 * its own), and the permissions (what the agent may do without asking; a chat's agent is
 * started in the one you chose, and changes with it at once).
 *
 * Projects are the folders you've opened (Open folder: their path, their git branches as
 * the host reads them, kept on this machine). A plain browser, with no host, adds a few
 * examples; the app has none (the user's ask).
 */
import type { ComponentType } from 'react'
import {
  KeyIcon,
  LaptopIcon,
  ShieldAskIcon,
  ShieldCheckIcon,
  ShieldReviewIcon,
  WorktreeIcon,
} from './icons'

export type Project = {
  /** An opened folder's absolute path; an example's name; empty for No folder. */
  id: string
  name: string
  /** Its path for people (the home folder as ~). */
  path: string
  /** The branch a chat starts on in this project: an opened folder's current branch. */
  main: string
  branches: string[]
  /** Opened from disk (not an example): its branches are read from git. */
  opened?: boolean
  /** The icon it wears in place of the folder (an id in `pages/project-icons.ts`). */
  icon?: string
  /** The colour its icon wears (an id in `projectLook.ts`; none: the text's). */
  color?: string
}

const OPENED_KEY = 'yolren.projects'

/** The folders you've opened, newest first (per origin, like the other saved lists). */
export function loadOpened(): Project[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPENED_KEY) ?? '[]')
    if (Array.isArray(saved)) {
      return saved.filter(
        (one): one is Project =>
          !!one && typeof one.id === 'string' && typeof one.name === 'string',
      )
    }
  } catch {
    // Unreadable: none.
  }
  return []
}

export function saveOpened(projects: Project[]) {
  try {
    localStorage.setItem(OPENED_KEY, JSON.stringify(projects))
  } catch {
    // Not saved: they're only remembered for convenience.
  }
}

/** A folder's name from its path: its last part. */
export const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path

/**
 * No folder: a chat with no project, first in the project menu. The host gives such a
 * chat a folder of its own to work in; its `cwd` is empty, as this id is, so the chat
 * list files it under this.
 */
export const NO_FOLDER: Project = {
  id: '',
  name: 'No folder',
  path: 'A chat on its own, with no project',
  main: '',
  branches: [],
}

/** A plain browser's example projects (the app never shows them). */
export const EXAMPLE_PROJECTS: Project[] = [
  {
    id: 'yolren',
    name: 'yolren',
    path: '~/code/yolren',
    main: 'main',
    branches: ['main', 'dev', 'feat/model-picker', 'feat/tray-menus', 'fix/chip-motion'],
  },
  {
    id: 'tastecode',
    name: 'tastecode',
    path: '~/code/tastecode',
    main: 'main',
    branches: ['main', 'dev', 'feat/prompt-bar-polish', 'fix/sidebar-spacing'],
  },
  {
    id: 'mobile',
    name: 'mobile',
    path: '~/code/mobile',
    main: 'main',
    branches: ['main', 'release/2.4', 'feat/offline-sync'],
  },
  {
    id: 'infra',
    name: 'infra',
    path: '~/code/infra',
    main: 'trunk',
    branches: ['trunk', 'staging', 'chore/terraform-1.9'],
  },
]

export type WorkspaceId = 'local' | 'worktree'

export const WORKSPACES: {
  id: WorkspaceId
  label: string
  detail: string
  icon: ComponentType<{ size?: number }>
}[] = [
  { id: 'local', label: 'Local', detail: 'In your own checkout', icon: LaptopIcon },
  { id: 'worktree', label: 'Worktree', detail: 'Isolated, on its own branch', icon: WorktreeIcon },
]

/** A branch name as you typed it, made one: spaces become dashes. */
export const branchName = (text: string) => text.trim().replace(/\s+/g, '-')

export type PermissionId = 'ask' | 'auto' | 'review' | 'full'

/** What the agent may do without asking, from the most careful to none at all. */
export const PERMISSIONS: {
  id: PermissionId
  label: string
  detail: string
  icon: ComponentType<{ size?: number }>
}[] = [
  {
    id: 'ask',
    label: 'Ask first',
    detail: 'Asks before edits and most commands',
    icon: ShieldAskIcon,
  },
  {
    id: 'auto',
    label: 'Auto-approve',
    detail: 'Edits project files without asking, asks before runs',
    icon: ShieldCheckIcon,
  },
  {
    id: 'review',
    label: 'Auto-review',
    detail: 'Runs what it judges lower-risk, a reviewer checks the rest',
    icon: ShieldReviewIcon,
  },
  { id: 'full', label: 'Full access', detail: 'Runs anything, never asks', icon: KeyIcon },
]
