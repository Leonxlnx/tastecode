import { defaultModel, sourceKey, type Source } from '../state/catalog'
import { modelLabel, modelNameOf } from '../state/model-names'
import type { ProjectsState, Session } from '../state/projects'
import { isArchived, lastActivity } from '../state/projects'
import { providerLook } from './provider-mark'
import type { ChatState, ChatsView, ChatView } from './types'

/** Waiting for you, then working, then the rest: what each chat's place in the list starts from. */
function urgency(chat: ChatView): number {
  switch (chat.state) {
    case 'approval':
    case 'input':
      return 2
    case 'starting':
    case 'working':
    case 'queued':
      return 1
    default:
      return 0
  }
}

/** Failed chats also move to Needs You until this phone has seen them.
 * That local read time lives with the native list. */
function group(chat: ChatView): number {
  if (chat.wakeAt !== null) return 3
  if (chat.state === 'approval' || chat.state === 'input') return 0
  return chat.pinned ? 1 : 2
}

/** The server's inbox status, folded into what a chat row says. */
export function chatState(session: Session): ChatState {
  switch (session.status) {
    case 'approval':
    case 'input':
    case 'failed':
    case 'starting':
    case 'working':
    case 'queued':
      return session.status
    default:
      return session.running ? 'working' : 'idle'
  }
}

/** The source a chat runs on, matched with its account first and without it second. */
function sourceOf(session: Session, sources: readonly Source[]): Source | undefined {
  const exact = sourceKey(session)
  const shared = sourceKey({ ...session, accountId: undefined })
  return (
    sources.find((source) => source.key === exact) ??
    sources.find((source) => sourceKey({ ...source, accountId: undefined }) === shared)
  )
}

/**
 * Every chat on the computer: requests first, then pins, then within each group the
 * chats waiting for you, the ones working, and the rest by last activity, so
 * the list answers "what is waiting for me" before "what happened lately".
 * Sources name each chat's agent and model, for filtering.
 */
export function chatsView(state: ProjectsState, sources: readonly Source[] = []): ChatsView {
  const chats: ChatView[] = []
  for (const project of state.projects) {
    for (const session of project.sessions) {
      const preview = state.previews?.get(session.id)
      const source = sourceOf(session, sources)
      const look = providerLook(session.provider, session.agent)
      // A chat with no model of its own runs its agent's default, as its composer shows.
      const chosen = session.model
        ? modelNameOf(source?.models ?? [], session.model)
        : source && defaultModel(source.models)?.displayName
      const model = chosen ? modelLabel(chosen) : null
      chats.push({
        id: session.id,
        title: session.title.trim() || 'New chat',
        projectPath: project.path,
        // A chat's private folder is needed to reopen it, but it has no project name.
        projectName: project.chat ? '' : project.name,
        state: chatState(session),
        unread: session.unread ?? false,
        pinned: session.pinned ?? false,
        archived: isArchived(session, state.sidebar),
        quiet: session.lifecycle?.state === 'settled',
        wakeAt: session.lifecycle?.state === 'snoozed' ? session.lifecycle.wakeAt : null,
        requestPreview: preview && preview.kind === session.status ? preview.text : null,
        at: lastActivity(session, state.activity),
        branch: session.worktreeBranch ?? null,
        sourceName: source?.name ?? look.label,
        mark: look.mark,
        modelName: model,
      })
    }
  }
  chats.sort(
    (left, right) =>
      group(left) - group(right) ||
      (left.wakeAt ?? 0) - (right.wakeAt ?? 0) ||
      Number(right.pinned) - Number(left.pinned) ||
      urgency(right) - urgency(left) ||
      right.at - left.at,
  )
  return {
    status: state.status,
    error: state.error ?? null,
    projects: state.projects.map((project) => ({
      path: project.path,
      name: project.name,
      pinned: project.pinned,
      chats: project.sessions.filter((session) => !isArchived(session, state.sidebar)).length,
    })),
    chats,
  }
}
