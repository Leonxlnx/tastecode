import type { Session } from 'electron'

/**
 * Settings › Browser › Clear browsing data. Signs out of every site: cookies, storage, service
 * workers and cache of the Browser's two sessions (the user's and the agent's) only. The
 * extensions keep their own data and background service workers (clearing those stopped an
 * extension's background until the next start).
 */
export async function clearBrowsingData(sessions: {
  user: Pick<Session, 'clearData' | 'extensions'>
  agent: Pick<Session, 'clearData'>
}): Promise<void> {
  await sessions.agent.clearData()
  const extensionOrigins = sessions.user.extensions
    .getAllExtensions()
    .map((extension) => `chrome-extension://${extension.id}`)
  await sessions.user.clearData(
    extensionOrigins.length > 0 ? { excludeOrigins: extensionOrigins } : {},
  )
}
