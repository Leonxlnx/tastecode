/**
 * The foot of Changes: commit what it lists with a message you write or have drafted, push
 * the branch (or publish one never pushed), and open a pull request from it, which then
 * comes up on the Pull requests page. The branch's pull request, once there is one, sits by
 * the branch's name and opens there too.
 *
 * Answered by the engine from TasteCode's server (`repo.*`, engine/git/write.ts): the
 * desktop host reads git but writes nothing. What it offers is the classic client's Review
 * tool's: a push only with commits to push or a branch to publish, a pull request only from
 * a branch pushed to origin and up to date. Nothing runs while the chat's turn does.
 */
import type { ClientMessage, HostMessage, RepoState } from '@yolren/contracts'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useCurrentChat, useSummary } from '../chat/store'
import { askPullRequest, type AskedPullRequest } from '../features/commit/ask'
import { host, request, type Changes } from '../host'
import { BranchIcon, MergedIcon, PrClosedIcon, RunningIcon } from '../icons'
import { PullRequestIcon } from '../pages/NavIcons'
import '../styles/features/commit.css'
import { Tip } from '../Tip'

const MAC = window.yolren
  ? window.yolren.platform === 'darwin'
  : navigator.userAgent.includes('Mac')
/** Commit, or open the pull request, from the keyboard. */
const SUBMIT_KEYS = MAC ? '⌘↩' : 'Ctrl Enter'

/** The words of the foot, in one place. */
export const COMMIT_WORDS = {
  message: 'Commit message',
  draft: 'Draft',
  drafting: 'Drafting…',
  draftHint: 'Draft a message',
  commit: (files: number) => `Commit ${files} ${files === 1 ? 'file' : 'files'}`,
  committed: (commit: string, branch?: string) =>
    `Committed ${commit.slice(0, 7)}${branch ? ` to ${branch}` : ''}`,
  push: 'Push',
  publish: 'Publish',
  pushHint: (ahead: number, upstream: string) =>
    `Push ${ahead} ${ahead === 1 ? 'commit' : 'commits'} to ${upstream}`,
  publishHint: (branch: string) => `Publish ${branch} to origin`,
  pushed: (branch: string, remote: string) => `Pushed ${branch} to ${remote}`,
  createPr: 'Create PR',
  into: 'into',
  title: 'Title',
  body: 'What it changes and why',
  asDraft: 'Draft',
  cancel: 'Cancel',
  create: 'Create',
  opened: (number: number) => `Opened pull request #${number}`,
  show: 'Show',
  showHint: 'Show in Pull requests',
  wait: 'Wait until the chat finishes its turn.',
  failed: 'That didn’t work.',
  state: { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' },
} as const

type Busy = 'draft' | 'commit' | 'push' | 'pr' | null

/** Asks the engine and waits for its answer. */
const ask = <K extends HostMessage['type']>(make: (id: string) => ClientMessage, reply: K) =>
  request(make, reply)

/** A commit message as a pull request: its first line the title, the rest the body. */
export function pullRequestFrom(message: string | null) {
  const lines = (message ?? '').replace(/\r\n?/g, '\n').trim().split('\n')
  return { title: lines[0]?.trim() ?? '', body: lines.slice(1).join('\n').trim() }
}

/** Changes' answer as a word: a new word means new changes, which a drafted message
    nobody touched no longer describes. */
const versionOf = (changes: Changes) =>
  changes.files.map((one) => `${one.file}:${one.status}:${one.added}:${one.removed}`).join('|')

export function CommitBox({
  path,
  changes,
  active,
  onChanged,
}: {
  /** The folder Changes lists. */
  path: string
  changes: Changes
  /** The tool is up: read only then. */
  active: boolean
  /** A commit changed what Changes lists: read it again. */
  onChanged: () => void
}) {
  const current = useCurrentChat()
  const summary = useSummary(current)
  // The chat on the card, when Changes shows its folder.
  const chat = summary && (summary.cwd || summary.work) === path ? summary.id : undefined
  const running = chat !== undefined && summary?.state === 'running'
  const files = changes.files.length
  const version = versionOf(changes)

  const [state, setState] = useState<RepoState | null>(null)
  const [reads, setReads] = useState(0)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState<Busy>(null)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<{ text: string; pr?: AskedPullRequest } | null>(null)
  const [form, setForm] = useState(false)
  // The last commit's message: a pull request opened after it starts from it.
  const [last, setLast] = useState<string | null>(null)
  const alive = useRef(true)
  /** The next read asks GitHub again (after a push or a new pull request). */
  const fresh = useRef(false)
  /** The message is a drafted one nobody has edited, and the changes it was drafted for. */
  const drafted = useRef<string | null>(null)
  const place = { path, ...(chat ? { inChat: chat } : {}) }

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // What the branch can do next: read as it comes up, when the branch or the changes move,
  // after each write, and when the window comes back to the front.
  useEffect(() => {
    if (!active || !host.engine) return
    let live = true
    const again = fresh.current
    fresh.current = false
    void ask(
      (id) => ({ type: 'repo.read', id, ...place, ...(again ? { fresh: true } : {}) }),
      'repo.state',
    ).then((answer) => {
      if (live) setState(answer.state)
    })
    return () => {
      live = false
    }
  }, [active, path, chat, changes.branch, files, reads])

  useEffect(() => {
    if (!active) return
    const onFocus = () => setReads((n) => n + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [active])

  // Other changes than the ones it was drafted for: the drafted message goes.
  useEffect(() => {
    if (drafted.current === null || drafted.current === version) return
    drafted.current = null
    setMessage('')
  }, [version])

  if (!host.engine) return null

  const branch = state?.branch ?? changes.branch ?? undefined
  const push = state?.push
  const create = state?.create
  const pr = state?.pr
  const anything = files > 0 || push || create || pr || error || done || form
  if (!anything) return null

  const ready = message.trim().length > 0 && !busy && !running

  const draft = async () => {
    if (busy) return
    setBusy('draft')
    setError(null)
    const answer = await ask((id) => ({ type: 'repo.draft', id, ...place }), 'repo.drafted')
    if (!alive.current) return
    setBusy(null)
    if (answer.error || !answer.message) return setError(answer.error ?? COMMIT_WORDS.failed)
    drafted.current = version
    setMessage(answer.message)
  }

  const commit = async () => {
    if (!ready) return
    const text = message
    setBusy('commit')
    setError(null)
    setDone(null)
    const answer = await ask(
      (id) => ({ type: 'repo.commit', id, ...place, message: text }),
      'repo.committed',
    )
    if (!alive.current) return
    setBusy(null)
    if (answer.error || !answer.commit) return setError(answer.error ?? COMMIT_WORDS.failed)
    drafted.current = null
    // What was typed while it ran stays: it's the next commit's.
    setMessage((now) => (now === text ? '' : now))
    setLast(text)
    setDone({ text: COMMIT_WORDS.committed(answer.commit, answer.branch) })
    onChanged()
    setReads((n) => n + 1)
  }

  const pushIt = async () => {
    if (busy || running) return
    setBusy('push')
    setError(null)
    setDone(null)
    const answer = await ask((id) => ({ type: 'repo.push', id, ...place }), 'repo.pushed')
    if (!alive.current) return
    setBusy(null)
    if (answer.error || !answer.branch || !answer.remote)
      setError(answer.error ?? COMMIT_WORDS.failed)
    else setDone({ text: COMMIT_WORDS.pushed(answer.branch, answer.remote) })
    // Even a refused push may have set the upstream or moved the remote branch.
    fresh.current = true
    setReads((n) => n + 1)
  }

  const open = async (input: { title: string; body: string; draft: boolean }) => {
    if (busy || running || !create) return
    setBusy('pr')
    setError(null)
    setDone(null)
    const answer = await ask(
      (id) => ({
        type: 'repo.pr',
        id,
        ...place,
        ...input,
        ...(create.base ? { base: create.base } : {}),
      }),
      'repo.opened',
    )
    if (!alive.current) return
    setBusy(null)
    fresh.current = true
    setReads((n) => n + 1)
    if (answer.error || !answer.pr) return setError(answer.error ?? COMMIT_WORDS.failed)
    const made: AskedPullRequest = {
      ...answer.pr,
      title: input.title,
      branch: create.branch,
      ...(create.base ? { base: create.base } : {}),
      draft: input.draft,
      folder: path,
    }
    setForm(false)
    setDone({ text: COMMIT_WORDS.opened(answer.pr.number), pr: made })
    askPullRequest(made)
  }

  const showPr = () => {
    if (!pr) return
    askPullRequest({
      repo: pr.repo,
      number: pr.number,
      url: pr.url,
      title: pr.title,
      branch: pr.branch,
      ...(pr.base ? { base: pr.base } : {}),
      draft: pr.state === 'draft',
      folder: path,
    })
  }

  const head = branch !== undefined
  return (
    <section className="f-commit" aria-label="Commit and push">
      {head && (
        <div className="f-commit-head">
          <span className="f-commit-branch">
            <BranchIcon size={14} />
            <span className="f-commit-name">{branch}</span>
          </span>
          {pr && (
            <button
              className="f-commit-pr yl-hov yl-tipped"
              data-state={pr.state}
              aria-label={`Pull request #${pr.number}: ${COMMIT_WORDS.state[pr.state]}. ${COMMIT_WORDS.showHint}`}
              onClick={showPr}
            >
              {pr.state === 'merged' ? (
                <MergedIcon size={14} />
              ) : pr.state === 'closed' ? (
                <PrClosedIcon size={14} />
              ) : (
                <PullRequestIcon size={14} />
              )}
              <span className="f-commit-num">#{pr.number}</span>
              <span className="f-commit-word">{COMMIT_WORDS.state[pr.state]}</span>
              <Tip label={COMMIT_WORDS.showHint} above />
            </button>
          )}
          <span className="f-commit-gap" />
          {push && (
            <button
              className="f-commit-btn yl-hov yl-tipped"
              disabled={busy !== null || running}
              aria-busy={busy === 'push' || undefined}
              aria-label={
                push.upstream
                  ? COMMIT_WORDS.pushHint(push.ahead, push.upstream)
                  : COMMIT_WORDS.publishHint(branch ?? '')
              }
              onClick={() => void pushIt()}
            >
              <Busyable busy={busy === 'push'}>
                {push.upstream ? COMMIT_WORDS.push : COMMIT_WORDS.publish}
                {push.ahead > 0 && <span className="f-commit-count">{push.ahead}</span>}
              </Busyable>
              <Tip
                label={
                  push.upstream
                    ? COMMIT_WORDS.pushHint(push.ahead, push.upstream)
                    : COMMIT_WORDS.publishHint(branch ?? '')
                }
                above
                end
              />
            </button>
          )}
          {create && !form && (
            <button
              className="f-commit-btn yl-hov"
              disabled={busy !== null || running}
              onClick={() => {
                setError(null)
                setDone(null)
                setForm(true)
              }}
            >
              {COMMIT_WORDS.createPr}
            </button>
          )}
        </div>
      )}

      {form && create ? (
        <PullRequestForm
          key="pr"
          branch={create.branch}
          base={create.base}
          from={pullRequestFrom(last)}
          busy={busy === 'pr'}
          blocked={running}
          onCreate={(input) => void open(input)}
          onCancel={() => {
            setError(null)
            setForm(false)
          }}
        />
      ) : (
        files > 0 && (
          <form
            className="yl-side__box f-commit-box"
            aria-label="Commit"
            onSubmit={(e) => {
              e.preventDefault()
              void commit()
            }}
          >
            <textarea
              className="yl-side__field"
              value={message}
              rows={1}
              placeholder={COMMIT_WORDS.message}
              aria-label={COMMIT_WORDS.message}
              spellCheck
              readOnly={busy === 'draft'}
              onChange={(e) => {
                drafted.current = null
                setMessage(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void commit()
                }
              }}
            />
            <div className="yl-side__tools">
              <button
                type="button"
                className="f-commit-btn yl-hov yl-tipped"
                aria-label={COMMIT_WORDS.draftHint}
                disabled={busy !== null}
                aria-busy={busy === 'draft' || undefined}
                onClick={() => void draft()}
              >
                {busy === 'draft' ? (
                  <>
                    <RunningIcon kind="chase" />
                    {COMMIT_WORDS.drafting}
                  </>
                ) : (
                  COMMIT_WORDS.draft
                )}
                <Tip label={COMMIT_WORDS.draftHint} above />
              </button>
              <span className="yl-side__gap" />
              <button
                className="f-commit-btn yl-tipped"
                data-ink=""
                disabled={!ready}
                aria-busy={busy === 'commit' || undefined}
                aria-label={COMMIT_WORDS.commit(files)}
              >
                <Busyable busy={busy === 'commit'}>{COMMIT_WORDS.commit(files)}</Busyable>
                <Tip label="Commit" keys={SUBMIT_KEYS} above end />
              </button>
            </div>
          </form>
        )
      )}

      {running && (files > 0 || push || form) && (
        <p className="yl-set__note f-commit-note">{COMMIT_WORDS.wait}</p>
      )}
      {error && (
        <p className="yl-set__note yl-set__note--error f-commit-note" role="alert">
          {error}
        </p>
      )}
      {done && !error && (
        <p className="f-commit-done" key={done.text} role="status">
          <span>{done.text}</span>
          {done.pr && (
            <button
              className="f-commit-btn yl-hov"
              onClick={() => done.pr && askPullRequest(done.pr)}
            >
              {COMMIT_WORDS.show}
            </button>
          )}
        </p>
      )}
    </section>
  )
}

/** A button's words, with the running mark over them while it works: it keeps its width. */
function Busyable({ busy, children }: { busy: boolean; children: ReactNode }) {
  return (
    <span className="f-commit-stack" data-busy={busy || undefined}>
      <span className="f-commit-verb">{children}</span>
      {busy && <RunningIcon kind="chase" />}
    </span>
  )
}

/** A pull request from the pushed branch: a title, what it's about, draft or not. */
function PullRequestForm({
  branch,
  base,
  from,
  busy,
  blocked,
  onCreate,
  onCancel,
}: {
  branch: string
  base: string | undefined
  from: { title: string; body: string }
  busy: boolean
  blocked: boolean
  onCreate: (input: { title: string; body: string; draft: boolean }) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(from.title)
  const [body, setBody] = useState(from.body)
  const [draft, setDraft] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => field.current?.focus(), [])
  const ready = title.trim().length > 0 && !busy && !blocked
  const submit = () => {
    if (ready) onCreate({ title: title.trim(), body, draft })
  }
  const keys = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      submit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    }
  }
  return (
    <form
      className="yl-side__box f-commit-box f-commit-form"
      aria-label="Create pull request"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <div className="f-commit-route">
        <PullRequestIcon size={14} />
        <code>{branch}</code>
        {base && (
          <>
            <span>{COMMIT_WORDS.into}</span>
            <code>{base}</code>
          </>
        )}
      </div>
      <input
        ref={field}
        className="f-commit-title"
        value={title}
        maxLength={256}
        placeholder={COMMIT_WORDS.title}
        aria-label="Pull request title"
        spellCheck
        autoComplete="off"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={keys}
      />
      <textarea
        className="yl-side__field"
        value={body}
        rows={2}
        placeholder={COMMIT_WORDS.body}
        aria-label="Pull request description"
        spellCheck
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={keys}
      />
      <div className="yl-side__tools">
        <button
          type="button"
          role="switch"
          aria-checked={draft}
          className="f-commit-switch yl-hov"
          onClick={() => setDraft((on) => !on)}
        >
          <span className="yl-switch" data-on={draft ? '' : undefined} aria-hidden />
          {COMMIT_WORDS.asDraft}
        </button>
        <span className="yl-side__gap" />
        <button type="button" className="f-commit-btn yl-hov" onClick={onCancel}>
          {COMMIT_WORDS.cancel}
        </button>
        <button
          className="f-commit-btn yl-tipped"
          data-ink=""
          disabled={!ready}
          aria-busy={busy || undefined}
          aria-label={COMMIT_WORDS.create}
        >
          <Busyable busy={busy}>{COMMIT_WORDS.create}</Busyable>
          <Tip label="Create pull request" keys={SUBMIT_KEYS} above end />
        </button>
      </div>
    </form>
  )
}
