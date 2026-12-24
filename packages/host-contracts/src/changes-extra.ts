/**
 * Changes for a folder git can't read: whether git itself is missing or gave no answer (neither
 * is "not a repository" or "no changes"),
 * and starting a repository in a folder that has none. Both answered by the desktop host.
 */

/** Added to `git.changes`. `git: 'missing'`: git couldn't be found to ask; `'failed'`: it took
    too long or stopped with an error, in its own words in `error` when it gave any. Either way
    `repo` and `files` say nothing about the folder. Absent: git answered. */
export type ChangesExtras = { git?: 'missing' | 'failed'; error?: string }

/** Added to `git.patch` when the patch is empty because there is nothing to read in it: a file only
    renamed, an empty one, one whose permissions alone changed, one that is as it was, or one
    that could not be read. */
export type PatchExtras = { nothing?: 'renamed' | 'empty' | 'mode' | 'same' | 'unread' }

/** Window → host. `git.init`: starts a repository (branch main) in a folder that is in none.
    Answered by `fs.done`. */
export type ChangesClientMessage = { type: 'git.init'; id: string; path: string }
