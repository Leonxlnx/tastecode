/**
 * Changes for a folder git can't read: whether git itself is missing or gave no answer (neither
 * is "not a repository" or "no changes"),
 * and starting a repository in a folder that has none. Both answered by the desktop host.
 */

/** Added to `git.changes`. `git: 'missing'`: git couldn't be found to ask; `'failed'`: it took
    too long or stopped with an error, in its own words in `error` when it gave any. Either way
    `repo` and `files` say nothing about the folder. Absent: git answered. */
export type ChangesExtras = { git?: 'missing' | 'failed'; error?: string }

/** Window → host. `git.init`: starts a repository (branch main) in a folder that is in none.
    Answered by `fs.done`. */
export type ChangesClientMessage = { type: 'git.init'; id: string; path: string }
