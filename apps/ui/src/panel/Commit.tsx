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
import type {
  ClientMessage,
  HostMessage,
  PullRequestCheck,
  RepoPullRequest,
  RepoState,
} from '@yolren/contracts'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { withTier } from '../chat/setupTier'
import { sendMessage, useChatInfo, useCurrentChat, useSummary } from '../chat/store'
import { chatFolder } from '../chat/folder'
import { askPullRequest, type AskedPullRequest } from '../features/commit/ask'
import {
  boxDrawn,
  chosenOf,
  footOf,
  isDrawn,
  resultSeen,
  setFoot,
  useFoot,
  type PullRequestText,
  type Undo,
} from '../features/commit/foot'
import {
  failingChecks,
  fixMessage,
  OPEN_MS,
  readAgainIn,
  readCheckLog,
  readFailing,
  statusOf,
  STATUS_WORDS,
  useReadAgain,
} from '../features/commit/status'
import { Fold } from '../Fold'
import { Gliding } from '../Gliding'
import { host, request, type Changes } from '../host'
import {
  BranchIcon,
  CheckDiscIcon,
  FailedIcon,
  MergedIcon,
  PrClosedIcon,
  RunningIcon,
} from '../icons'
import { PullRequestIcon } from '../pages/NavIcons'
import {
  branchFrom,
  goalOf,
  onDefaultBranch,
  shipSummary,
  SHIP_WORDS,
  type ShipResult,
} from '../features/commit/ship'
import '../styles/features/commit.css'
import { Tip } from '../Tip'
import { ShipForm } from './Ship'

const MAC = window.yolren
  ? window.yolren.platform === 'darwin'
  : navigator.userAgent.includes('Mac')
/** Commit, or open the pull request, from the keyboard. */
const SUBMIT_KEYS = MAC ? '⌘↩' : 'Ctrl Enter'

const grouped = (count: number) => count.toLocaleString('en-US')

/** The words of the foot, in one place. */
export const COMMIT_WORDS = {
  message: 'Commit message',
  draft: 'Draft',
  drafting: 'Drafting…',
  draftHint: 'Draft a message',
  commit: (files: number, of = files, inPart = false) =>
    inPart && files > 0
      ? 'Commit selected'
      : files === of
        ? `Commit ${grouped(files)} ${files === 1 ? 'file' : 'files'}`
        : `Commit ${grouped(files)} of ${grouped(of)}`,
  committed: (commit: string, branch?: string) =>
    `Committed ${commit.slice(0, 7)}${branch ? ` to ${branch}` : ''}`,
  undo: 'Undo',
  undone: 'Commit undone. Its changes are here again.',
  drafted: 'Drafted over your message.',
  push: 'Push',
  publish: 'Publish',
  pushHint: (ahead: number, upstream: string) =>
    `Push ${ahead} ${ahead === 1 ? 'commit' : 'commits'} to ${upstream}`,
  publishHint: (branch: string, remote = 'origin') => `Publish ${branch} to ${remote}`,
  pushed: (branch: string, remote: string) => `Pushed ${branch} to ${remote}`,
  createPr: 'Create PR',
  into: 'into',
  title: 'Title',
  body: 'What it changes and why',
  asDraft: 'As a draft',
  cancel: 'Cancel',
  create: 'Create',
  opened: (number: number) => `Opened pull request #${number}`,
  show: 'Show',
  showHint: 'Show in Pull requests',
  wait: 'Wait until the chat finishes its turn.',
  failed: 'That didn’t work.',
  still: { commit: 'Still committing…', push: 'Still pushing…' },
  stop: 'Stop',
  run: 'Run',
  runHint: 'Run it in the terminal',
  noBranch: 'Not on a branch',
  newBranch: 'New branch',
  start: 'Start',
  started: (branch: string) => `Started ${branch}. Your changes came along.`,
  state: { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' },
} as const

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
const versionOf = (files: Changes['files']) =>
  files.map((one) => `${one.file}:${one.status}:${one.added}:${one.removed}`).join('|')

/** A git command with nothing left to fill in and nothing a shell would read as its own. */
const RUNS_AS_IS = /^git [\w./:=@ -]+$/

/** An error as git or the server said it, a line for each of its lines (git's run on over
    several, and a command to type is one of them): a line that is a git command is shown as
    one, to select and copy, with a button that runs it where it can run as it stands. */
export function ErrorLines({ text, onRun }: { text: string; onRun?: (line: string) => void }) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  return lines.map((line, at) =>
    /^git\s/.test(line.trim()) ? (
      <span key={at} className="f-commit-line f-commit-todo">
        <code className="f-commit-cmd">{line.trim()}</code>
        {onRun && RUNS_AS_IS.test(line.trim()) && (
          <button
            type="button"
            className="f-commit-btn yl-hov yl-tipped"
            aria-label={COMMIT_WORDS.runHint}
            onClick={() => onRun(line.trim())}
          >
            {COMMIT_WORDS.run}
            <Tip label={COMMIT_WORDS.runHint} above end />
          </button>
        )}
      </span>
    ) : (
      <span key={at} className="f-commit-line">
        {line}
      </span>
    ),
  )
}

export function CommitBox({
  path,
  changes,
  active,
  upToDate,
  onChanged,
  onRun,
}: {
  /** The folder Changes lists. */
  path: string
  changes: Changes
  /** The tool is up: read only then. */
  active: boolean
  /** `changes` was read since the tool came up. */
  upToDate: boolean
  /** A commit changed what Changes lists: read it again. */
  onChanged: () => void
  /** Runs a command in the folder's terminal, which comes up. */
  onRun?: (line: string) => void
}) {
  const current = useCurrentChat()
  const summary = useSummary(current)
  // The chat on the card, when Changes shows its folder.
  const chat = summary && chatFolder(summary) === path ? summary.id : undefined
  const running = chat !== undefined && summary?.state === 'running'
  const files = changes.files.length

  const [state, setState] = useState<RepoState | null>(null)
  const [reads, setReads] = useState(0)
  /** Answers to those reads: the wait for the next one counts from the latest. */
  const [answers, setAnswers] = useState(0)
  // Kept outside: what runs goes on, and what was typed stays, when another folder's chat
  // comes on the card.
  const { message, out, parts, drafted, last, form, ship, busy, error, done, writes } =
    useFoot(path)
  // The files the next commit takes; `only` names them when it isn't every one.
  const left = new Set(out)
  const chosen = changes.files.filter((one) => !left.has(one.file))
  const only = chosenOf(changes.files, out, parts)
  const version = versionOf(chosen) + (only?.without ? JSON.stringify(only.without) : '')
  const commitWord = COMMIT_WORDS.commit(chosen.length, files, only?.without !== undefined)
  /** The name typed for a branch, while a folder on none gets one. */
  const [naming, setNaming] = useState<string | null>(null)
  const alive = useRef(true)
  const place = { path, ...(chat ? { inChat: chat } : {}) }

  useEffect(() => boxDrawn(path), [path])
  useEffect(() => {
    if (active && (error || done)) resultSeen(path)
  }, [active, path, error, done])

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  // What the branch can do next: read as it comes up, when the branch or the changes move,
  // after each write, when the chat's turn starts or ends (its agent may have pushed or
  // opened a pull request), and when the window comes back to the front.
  useEffect(() => {
    if (!active || !host.engine) return
    let live = true
    // A Ship form that is up already, from before a restart, says where it goes too.
    const again = readFresh.delete(path) || (state === null && ship !== null)
    void ask(
      (id) => ({ type: 'repo.read', id, ...place, ...(again ? { fresh: true } : {}) }),
      'repo.state',
    ).then((answer) => {
      if (!live) return
      setState(answer.state)
      setAnswers((n) => n + 1)
    })
    return () => {
      live = false
    }
  }, [active, path, chat, changes.branch, files, reads, writes, running])

  useEffect(() => {
    if (!active) return
    const onFocus = () => setReads((n) => n + 1)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [active])

  // Its pull request's checks and review move on GitHub on their own: read again while
  // Changes is up and the window can be seen (features/commit/status.ts). The wait starts
  // over when a read is asked and again when its answer comes: the server keeps GitHub's
  // answer for a minute from when gh finished, so a wait counted from the ask alone would
  // land inside that minute and get the same answer back.
  useReadAgain(
    active && host.engine ? readAgainIn(state?.pr) : null,
    reads + writes + answers,
    () => setReads((n) => n + 1),
  )

  // Which checks failed, while they fail: asked of the host again at most every five minutes,
  // and at once when a new failure follows checks that ran again.
  const failingPr = state?.pr && failingChecks(state.pr) ? state.pr : undefined
  const failKey = failingPr ? `${failingPr.repo}#${failingPr.number}` : null
  const [failing, setFailing] = useState<{ key: string; checks: PullRequestCheck[] } | null>(null)
  const asked = useRef<{ key: string; at: number } | null>(null)
  const currentFail = useRef(failKey)
  useEffect(() => {
    currentFail.current = failKey
  })
  useEffect(() => {
    if (!failKey || !failingPr) {
      asked.current = null
      setFailing(null)
      return
    }
    if (!active) return
    const last = asked.current
    if (last?.key === failKey && Date.now() - last.at < OPEN_MS) return
    asked.current = { key: failKey, at: Date.now() }
    void readFailing(failingPr.repo, failingPr.number).then((answer) => {
      if (alive.current && currentFail.current === failKey)
        setFailing({ key: failKey, checks: answer.checks })
    })
  }, [active, failKey, state])

  // Other changes than the ones it was drafted for: the drafted message goes. Another window
  // tab's box shares the message: one that isn't in front, or came up a moment ago, still holds
  // an old list, which says nothing about it.
  useEffect(() => {
    if (!active || !upToDate) return
    if (drafted !== null && drafted !== version) setFoot(path, { drafted: null, message: '' })
  }, [active, upToDate, path, drafted, version])

  // A file that has no changes any more is not left out of the next ones it gets.
  const named = [...out, ...Object.keys(parts)]
  const gone = named.some((one) => !changes.files.some(({ file }) => file === one))
  useEffect(() => {
    if (!active || !upToDate || !gone) return
    const listed = new Set(changes.files.map((one) => one.file))
    const now = footOf(path)
    setFoot(path, {
      out: now.out.filter((one) => listed.has(one)),
      parts: Object.fromEntries(Object.entries(now.parts).filter(([file]) => listed.has(file))),
    })
  }, [active, upToDate, path, gone, changes])

  if (!host.engine) return null

  const branch = state?.branch ?? changes.branch ?? undefined
  const push = state?.push
  const create = state?.create
  const pr = state?.pr
  const anything = files > 0 || push || create || pr || error || done || form || ship
  if (!anything) return <Gliding of="" />

  // The one write under way here, Ship's own included.
  const step = busy ?? ship?.step
  const ready = message.trim().length > 0 && chosen.length > 0 && !busy && !running

  const draft = async () => {
    if (busy) return
    // What the user typed: the draft takes its place, and Undo brings it back.
    const typed = drafted === null && message.trim() ? message : null
    setFoot(path, { busy: 'draft', error: null, done: null })
    const answer = await ask(
      (id) => ({ type: 'repo.draft', id, ...place, ...only }),
      'repo.drafted',
    )
    setFoot(
      path,
      answer.error || !answer.message
        ? { busy: null, error: answer.error ?? COMMIT_WORDS.failed }
        : {
            busy: null,
            drafted: version,
            message: answer.message,
            ...(typed ? { done: { text: COMMIT_WORDS.drafted, undo: { message: typed } } } : {}),
          },
    )
  }

  const commit = async () => {
    if (!ready) return
    const text = message
    setFoot(path, { busy: 'commit', error: null, done: null })
    const answer = await ask(
      (id) => ({
        type: 'repo.commit',
        id,
        ...place,
        message: text,
        ...only,
      }),
      'repo.committed',
    )
    if (answer.error || !answer.commit)
      return setFoot(path, { busy: null, error: answer.error ?? COMMIT_WORDS.failed })
    committed(text)
    setFoot(path, {
      busy: null,
      done: {
        text: COMMIT_WORDS.committed(answer.commit, answer.branch),
        undo: { message: text, commit: answer.commit, out, parts },
      },
    })
  }

  const undo = async (was: Undo) => {
    if (step || running) return
    const { commit: made } = was
    if (made === undefined)
      return setFoot(path, { drafted: null, message: was.message, done: null })
    setFoot(path, { busy: 'undo', error: null })
    const answer = await ask(
      (id) => ({ type: 'repo.undo', id, ...place, commit: made }),
      'repo.undone',
    )
    if (answer.error) return setFoot(path, { busy: null, done: null, error: answer.error })
    const now = footOf(path)
    setFoot(path, {
      busy: null,
      drafted: null,
      // What was typed since is the next commit's, and stays.
      message: now.message.trim() ? now.message : was.message,
      last: null,
      out: was.out ?? now.out,
      parts: was.parts ?? now.parts,
      writes: now.writes + 1,
      done: { text: COMMIT_WORDS.undone },
    })
    onChanged()
  }

  /** `text` is a commit's message now. */
  const committed = (text: string) => {
    const now = footOf(path)
    setFoot(path, {
      drafted: null,
      // What was typed while it ran stays: it's the next commit's.
      message: now.message === text ? '' : now.message,
      last: text,
      writes: now.writes + 1,
    })
    onChanged()
  }

  /** The remote may have changed: the next read asks GitHub again. */
  const sent = () => {
    readFresh.add(path)
    setFoot(path, { writes: footOf(path).writes + 1 })
  }

  const startBranch = async (name: string) => {
    if (step || running || !name.trim()) return
    setFoot(path, { busy: 'branch', error: null, done: null })
    const answer = await ask(
      (id) => ({ type: 'repo.branch', id, ...place, branch: name.trim() }),
      'repo.branched',
    )
    if (answer.error || !answer.branch)
      return setFoot(path, { busy: null, error: answer.error ?? COMMIT_WORDS.failed })
    setNaming(null)
    setFoot(path, { busy: null, done: { text: COMMIT_WORDS.started(answer.branch) } })
    sent()
    onChanged()
  }

  const pushIt = async () => {
    if (step || running) return
    setFoot(path, { busy: 'push', error: null, done: null })
    const answer = await ask(
      (id) => ({
        type: 'repo.push',
        id,
        ...place,
        ...(state?.headOid && branch
          ? { expectedCheckout: { branch, headOid: state.headOid } }
          : {}),
      }),
      'repo.pushed',
    )
    setFoot(
      path,
      answer.error || !answer.branch || !answer.remote
        ? { busy: null, error: answer.error ?? COMMIT_WORDS.failed }
        : { busy: null, done: { text: COMMIT_WORDS.pushed(answer.branch, answer.remote) } },
    )
    // Even a refused push may have set the upstream or moved the remote branch.
    sent()
  }

  const open = async (input: PullRequestText) => {
    if (step || running || !create) return
    setFoot(path, { busy: 'pr', error: null, done: null })
    const answer = await ask(
      (id) => ({
        type: 'repo.pr',
        id,
        ...place,
        ...input,
        ...(create.base ? { base: create.base } : {}),
        ...(state?.into ? { repo: state.into.repo } : {}),
      }),
      'repo.opened',
    )
    sent()
    if (answer.error || !answer.pr)
      return setFoot(path, { busy: null, error: answer.error ?? COMMIT_WORDS.failed })
    const made: AskedPullRequest = {
      ...answer.pr,
      title: input.title,
      branch: create.branch,
      ...(create.base ? { base: create.base } : {}),
      draft: input.draft,
      folder: path,
    }
    setFoot(path, {
      busy: null,
      form: null,
      done: { text: COMMIT_WORDS.opened(answer.pr.number), pr: made },
    })
    // Its page takes nobody away from another folder's chat: Show is there on return.
    if (isDrawn(path)) askPullRequest(made)
  }

  // What Ship did: a commit counts as the commit box's would, the branch is read again (with
  // GitHub, so its pull request's chip and checks come), and the end says what happened.
  const shipped = (result: ShipResult, text: string) => {
    if (result.done.includes('commit')) committed(text)
    sent()
    const said = shipSummary(result)
    if (result.failed)
      return setFoot(path, {
        ship: null,
        error: `${said}\n${result.failed.error}`,
        // Not committed: what was written in the form is the commit box's again, for the next try.
        ...(result.done.includes('commit') ? {} : { drafted: null, message: text }),
      })
    const made = result.pr
    setFoot(path, {
      ship: null,
      done: {
        text: said,
        ...(made && result.branch
          ? {
              pr: {
                ...made,
                title: text.trim().split('\n')[0]?.trim() ?? '',
                branch: result.branch,
                ...(result.base ? { base: result.base } : {}),
                draft: false,
                folder: path,
              },
            }
          : {}),
      },
    })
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

  const writing = step === 'commit' || step === 'push' ? step : null
  const head = branch !== undefined
  const checks = failing && failing.key === failKey ? failing.checks : NO_CHECKS
  const status = head && pr ? statusOf(pr, checks) : undefined
  const waits = running && (files > 0 || push || form || ship)
  // A form names the branch itself; over it, the row stays only for a pull request.
  const row = head && (pr !== undefined || !(ship || (form && create)))
  // Read, and no branch: a commit here would be on none.
  const loose = !head && state !== null && changes.repo
  // Which of its parts are up: with another one, the foot's height glides.
  const shown = [
    loose && (naming === null ? 'loose' : 'naming'),
    row && 'head',
    (status?.checks || status?.review) && 'status',
    ship ? `ship ${ship.step ? 'steps' : ''}` : form && create ? 'pr' : files > 0 && 'commit',
    waits && 'waits',
    error ? `error ${error}` : done && `done ${done.text}`,
  ]
  return (
    <Gliding of={shown.filter(Boolean).join(', ')}>
      <section className="f-commit" aria-label="Commit and push">
        {loose && (
          <div className="f-commit-head">
            <BranchIcon size={14} />
            {naming === null ? (
              <>
                <span className="f-commit-name">{COMMIT_WORDS.noBranch}</span>
                <span className="f-commit-gap" />
                <button
                  className="f-commit-btn yl-hov"
                  disabled={!!step || running}
                  onClick={() => setNaming(summary?.title ? branchFrom(summary.title) : '')}
                >
                  {COMMIT_WORDS.newBranch}
                </button>
              </>
            ) : (
              <form
                className="f-commit-naming"
                aria-label={COMMIT_WORDS.newBranch}
                onSubmit={(e) => {
                  e.preventDefault()
                  void startBranch(naming)
                }}
              >
                <input
                  className="f-ship-branch"
                  autoFocus
                  value={naming}
                  maxLength={200}
                  placeholder={COMMIT_WORDS.newBranch}
                  aria-label={COMMIT_WORDS.newBranch}
                  spellCheck={false}
                  autoComplete="off"
                  readOnly={busy !== null}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setNaming(e.target.value.replace(/\s+/g, '-'))}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
                    e.preventDefault()
                    setNaming(null)
                  }}
                />
                <span className="f-commit-gap" />
                <button
                  type="button"
                  className="f-commit-btn yl-hov"
                  onClick={() => setNaming(null)}
                >
                  {COMMIT_WORDS.cancel}
                </button>
                <button
                  className="f-commit-btn"
                  data-ink=""
                  disabled={!!step || running || !naming.trim()}
                  aria-busy={busy === 'branch' || undefined}
                >
                  <Busyable busy={busy === 'branch'}>{COMMIT_WORDS.start}</Busyable>
                </button>
              </form>
            )}
          </div>
        )}
        {row && (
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
                disabled={!!step || running}
                aria-busy={busy === 'push' || undefined}
                aria-label={
                  push.upstream
                    ? COMMIT_WORDS.pushHint(push.ahead, push.upstream)
                    : COMMIT_WORDS.publishHint(branch ?? '', push.remote)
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
                      : COMMIT_WORDS.publishHint(branch ?? '', push.remote)
                  }
                  above
                  end
                />
              </button>
            )}
            {create && !form && (
              <button
                className="f-commit-btn yl-hov"
                disabled={!!step || running}
                onClick={() =>
                  setFoot(path, {
                    error: null,
                    done: null,
                    form: { ...pullRequestFrom(last), draft: false },
                  })
                }
              >
                {COMMIT_WORDS.createPr}
              </button>
            )}
          </div>
        )}
        {head && pr && <PrStatus pr={pr} failing={checks} chat={chat} running={running} />}

        {ship ? (
          <ShipForm
            key="ship"
            path={path}
            active={active}
            chat={chat}
            run={ship}
            branch={branch}
            state={state}
            only={only}
            blocked={running}
            onDone={shipped}
            onCancel={() => setFoot(path, { error: null, ship: null })}
          />
        ) : form && create ? (
          <PullRequestForm
            key="pr"
            branch={create.branch}
            into={goalOf(state, create.base)}
            text={form}
            onText={(change) => {
              const now = footOf(path).form
              if (now) setFoot(path, { form: { ...now, ...change } })
            }}
            busy={busy === 'pr'}
            blocked={running}
            onCreate={(input) => void open(input)}
            onCancel={() => setFoot(path, { error: null, form: null })}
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
                onChange={(e) =>
                  setFoot(path, {
                    drafted: null,
                    message: e.target.value,
                    // Undo would take what is typed now with it.
                    ...(done?.undo && !done.undo.commit ? { done: null } : {}),
                  })
                }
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
                  disabled={busy !== null || chosen.length === 0}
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
                  {/* It would lie over the message that has just come, under a resting pointer. */}
                  {!message.trim() && <Tip label={COMMIT_WORDS.draftHint} above />}
                </button>
                <span className="yl-side__gap" />
                {head && (
                  <button
                    type="button"
                    className="f-commit-btn yl-hov yl-tipped"
                    aria-label={SHIP_WORDS.shipHint}
                    disabled={!!step || running || chosen.length === 0}
                    onClick={() => {
                      setFoot(path, {
                        error: null,
                        done: null,
                        ship: {
                          name: onDefaultBranch(branch, state) ? branchFrom(summary?.title) : '',
                          message,
                          draft: false,
                        },
                      })
                      // The form says where the pull request goes: the server finds that out now
                      // if it hasn't yet.
                      readFresh.add(path)
                      setReads((n) => n + 1)
                    }}
                  >
                    {SHIP_WORDS.ship}
                    <Tip label={SHIP_WORDS.shipHint} above end />
                  </button>
                )}
                <button
                  className="f-commit-btn yl-tipped"
                  data-ink=""
                  disabled={!ready}
                  aria-busy={busy === 'commit' || undefined}
                  aria-label={commitWord}
                >
                  <Busyable busy={busy === 'commit'}>{commitWord}</Busyable>
                  <Tip
                    label={
                      branch && onDefaultBranch(branch, state) ? `Commit to ${branch}` : 'Commit'
                    }
                    keys={SUBMIT_KEYS}
                    above
                    end
                  />
                </button>
              </div>
            </form>
          )
        )}

        {writing && (
          <StillRunning
            key={writing}
            what={writing}
            onStop={() => host.send({ type: 'repo.stop', ...place })}
          />
        )}
        {waits && <p className="yl-set__note f-commit-note">{COMMIT_WORDS.wait}</p>}
        {error && (
          <p className="yl-set__note yl-set__note--error f-commit-note" role="alert">
            <ErrorLines text={error} {...(onRun ? { onRun } : {})} />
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
            {done.undo && (
              <button
                className="f-commit-btn yl-hov"
                disabled={!!step || running}
                aria-busy={busy === 'undo' || undefined}
                onClick={() => done.undo && void undo(done.undo)}
              >
                <Busyable busy={busy === 'undo'}>{COMMIT_WORDS.undo}</Busyable>
              </button>
            )}
          </p>
        )}
      </section>
    </Gliding>
  )
}

/** The folders whose next read asks GitHub again (after a push or a new pull request). */
const readFresh = new Set<string>()

/** How long a commit or a push runs before it is worth a word. */
const LONG_MS = 5000

/** A commit or push that takes long (its hooks run tests, or there is much to send): it can be
    stopped. */
function StillRunning({ what, onStop }: { what: 'commit' | 'push'; onStop: () => void }) {
  const [long, setLong] = useState(false)
  const [stopped, setStopped] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setLong(true), LONG_MS)
    return () => clearTimeout(timer)
  }, [])
  return (
    <Fold>
      {long && (
        <p className="f-commit-done" role="status">
          <span>{COMMIT_WORDS.still[what]}</span>
          <button
            type="button"
            className="f-commit-btn yl-hov"
            disabled={stopped}
            onClick={() => {
              setStopped(true)
              onStop()
            }}
          >
            {COMMIT_WORDS.stop}
          </button>
        </p>
      )}
    </Fold>
  )
}

const NO_CHECKS: PullRequestCheck[] = []
/** How long Fix CI stays busy after sending, while the chat's turn gets going. */
const SENT_HOLD_MS = 3000

/**
 * Where the branch's open pull request stands, under its row: its checks (which one failed),
 * with the Pull requests list's own marks and words, its review (asked-for changes in the
 * list's amber), and Fix CI once a failed check is known and the chat works in this folder.
 */
function PrStatus({
  pr,
  failing,
  chat,
  running,
}: {
  pr: RepoPullRequest
  failing: PullRequestCheck[]
  chat: string | undefined
  running: boolean
}) {
  const { checks, review } = statusOf(pr, failing)
  if (!checks && !review) return null
  const fix = checks?.state === 'failing' && failing.length > 0 && chat !== undefined
  return (
    <div className="f-commit-status" aria-label="Pull request status">
      {checks && (
        <>
          <span className="yl-pr__check" data-checks={checks.state}>
            {checks.state === 'failing' ? (
              <FailedIcon />
            ) : checks.state === 'pending' ? (
              <RunningIcon kind="chase" />
            ) : (
              <CheckDiscIcon />
            )}
          </span>
          <span className="f-commit-checks">{checks.words}</span>
        </>
      )}
      {checks && review && (
        <span className="f-commit-sep" aria-hidden>
          ·
        </span>
      )}
      {review && (
        <span className="yl-pr__word" data-high={review.state === 'changes' || undefined}>
          {review.words}
        </span>
      )}
      <span className="f-commit-gap" />
      {fix &&
        (running ? (
          // While the turn runs nothing is read from the chat: its stream stays out of here.
          <button className="f-commit-btn yl-hov" disabled>
            {STATUS_WORDS.fix}
          </button>
        ) : (
          <FixCi pr={pr} failing={failing} chat={chat} />
        ))}
    </div>
  )
}

/** Hands the chat's agent the failed check and the end of its log, as one plain message, on
    the chat's own agent, model and mode. */
function FixCi({
  pr,
  failing,
  chat,
}: {
  pr: RepoPullRequest
  failing: PullRequestCheck[]
  chat: string
}) {
  const setup = useChatInfo(chat)?.setup
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const fix = async () => {
    if (busy || !setup) return
    setBusy(true)
    const first = failing[0]
    const log = first?.url ? await readCheckLog(first.url) : {}
    // Its words are the job's and the check's, which may name any agent: none of them is asked for.
    sendMessage(chat, [{ text: fixMessage(pr, failing, log), passedOn: true }], withTier(setup))
    // Held a moment longer, until the chat says its turn runs: a second press isn't a
    // second message.
    setTimeout(() => {
      if (alive.current) setBusy(false)
    }, SENT_HOLD_MS)
  }
  return (
    <button
      className="f-commit-btn yl-hov yl-tipped"
      disabled={busy || !setup}
      aria-busy={busy || undefined}
      aria-label={STATUS_WORDS.fixHint}
      onClick={() => void fix()}
    >
      <Busyable busy={busy}>{STATUS_WORDS.fix}</Busyable>
      <Tip label={STATUS_WORDS.fixHint} above end />
    </button>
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
  into,
  text: { title, body, draft },
  onText,
  busy,
  blocked,
  onCreate,
  onCancel,
}: {
  branch: string
  into: string | undefined
  text: PullRequestText
  onText: (change: Partial<PullRequestText>) => void
  busy: boolean
  blocked: boolean
  onCreate: (input: PullRequestText) => void
  onCancel: () => void
}) {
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
        {into && (
          <>
            <span>{COMMIT_WORDS.into}</span>
            <code>{into}</code>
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
        onChange={(e) => onText({ title: e.target.value })}
        onKeyDown={keys}
      />
      <textarea
        className="yl-side__field"
        value={body}
        rows={2}
        placeholder={COMMIT_WORDS.body}
        aria-label="Pull request description"
        spellCheck
        onChange={(e) => onText({ body: e.target.value })}
        onKeyDown={keys}
      />
      <div className="yl-side__tools">
        <button
          type="button"
          role="switch"
          aria-checked={draft}
          className="f-commit-switch yl-hov"
          onClick={() => onText({ draft: !draft })}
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
