/**
 * A failed check's log, for "Fix CI": the window asks the desktop host for the last lines of
 * the log of a check that failed (its `PullRequestCheck.url` from `prs.detail`), and hands
 * them to the chat's agent as plain text. The host reads it through the GitHub CLI, signed in
 * as you; it writes nothing. Only a GitHub Actions job has a log to read; any other check
 * answers with an `error`.
 */

/** Window → host. `url`: the check's page, `https://github.com/<owner>/<name>/actions/runs/
    <run>/job/<job>`. Answered by `prs.log`. */
export type ChecksClientMessage = { type: 'prs.log'; id: string; url: string }

/** Host → window. `text`: the log's last lines, with GitHub's timestamps and colours taken
    out; `error`: why there are none, in words to show. */
export type ChecksHostMessage = { type: 'prs.log'; id: string; text?: string; error?: string }
