/**
 * Changes for a folder git can't read: whether git itself is missing (not "not a repository"),
 * and starting a repository in a folder that has none. Both answered by the desktop host.
 */

/** Added to `git.changes`. `git: 'missing'`: git couldn't be found to ask, so `repo: false`
    says nothing about the folder. Absent: git answered. */
export type ChangesExtras = { git?: 'missing' }

/** Window → host. `git.init`: starts a repository (branch main) in a folder that is in none.
    Answered by `fs.done`. */
export type ChangesClientMessage = { type: 'git.init'; id: string; path: string }
