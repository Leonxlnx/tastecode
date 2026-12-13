import type { Session } from 'electron'
import type { SitePermissionStore } from './browser-permissions.js'

/**
 * Settings › Browser › Clear browsing data. Signs out of every site: cookies, storage, service
 * workers and cache of the Browser's two sessions (the user's and the agent's) only, and
 * forgets what the user answered sites that asked for the camera, microphone or
 * notifications, so they ask again. The agent's session keeps no such answers: a tab an agent
 * drives is never asked and never given any. The extensions keep their own data and
 * background service workers (clearing those stopped an extension's background until the next
 * start).
 */
export async function clearBrowsingData(sessions: {
  user: Pick<Session, 'clearData' | 'extensions'>
  agent: Pick<Session, 'clearData'>
  permissions: Pick<SitePermissionStore, 'forget'>
}): Promise<void> {
  // First, and on its own: it can't fail, and a site's permission goes even if a session's
  // data could not be cleared.
  sessions.permissions.forget()
  await sessions.agent.clearData()
  const extensionOrigins = sessions.user.extensions
    .getAllExtensions()
    .map((extension) => `chrome-extension://${extension.id}`)
  await sessions.user.clearData(
    extensionOrigins.length > 0 ? { excludeOrigins: extensionOrigins } : {},
  )
}
