/**
 * Settings › GitHub: who is signed in to GitHub's own tool, and which pull requests are shown.
 *
 * The accounts are one row each. While they are read for the first time the row that looks for them
 * stands where the first of them will, as tall as it: nothing moves when it comes. Read again, they
 * stay as they were and only the sign at the top turns; what a press started (Use, a sign-in) says so
 * in its own row until the tool has told how it ended.
 */
import { useEffect, useState, type ReactNode } from 'react'
import type { GitHubAccount, GitHubStatus } from '@yolren/contracts'
import { Avatar } from '../Avatar'
import {
  setGitHubPrefs,
  startGitHubSignIn,
  switchGitHub,
  useGitHubAccount,
  useGitHubPrefs,
  useGitHubSignIn,
} from '../connect'
import { Fold, FoldEach } from '../Fold'
import { GitHubSignIn } from '../GitHubSignIn'
import { GitHubIcon, RefreshIcon, RunningIcon } from '../icons'
import { ProjectIcon, PullRequestIcon } from '../pages/NavIcons'
import { Toggle } from '../Settings'
import { WINDOWS } from '../system'
import { Tip } from '../Tip'
import { readGitHub, useGitHubStatus, type GitHubRead } from './github-status'
import { Heading, PageTop, SettingRow, Sign } from './parts'

const MAC = navigator.userAgent.includes('Mac')

/** What one line in a terminal brings GitHub's tool. */
const INSTALL = MAC ? 'brew install gh' : WINDOWS ? 'winget install GitHub.cli' : ''

/** Something is on its way: as tall as an account's row, in its place. */
function Under({ words }: { words: string }) {
  return (
    <div className="yl-set__option f-gh-under" data-big="" role="status">
      <Sign>
        <RunningIcon kind="chase" />
      </Sign>
      <span className="yl-set__words">
        <span className="yl-set__label">{words}</span>
      </span>
    </div>
  )
}

function AccountRow({
  one,
  status,
  switching,
  onUse,
}: {
  one: GitHubAccount
  status: GitHubStatus
  /** The account that is being switched to, if any. */
  switching: string | null
  onUse: (login: string) => void
}) {
  const here = switching === one.login
  const signIn = useGitHubSignIn()?.step
  const signingIn = signIn === 'starting' || signIn === 'code'
  return (
    <div className="yl-set__account">
      <div className="yl-set__line" data-big="">
        <div className="yl-set__row" data-still="">
          <Sign>
            {one.active && status.avatar ? (
              <Avatar who={one.login} src={status.avatar} size={20} />
            ) : (
              <GitHubIcon />
            )}
          </Sign>
          <span className="yl-set__words">
            <span className="f-set__named">
              <span className="yl-set__name" title={one.login}>
                {one.login}
              </span>
              {one.active && one.ok && status.accounts.length > 1 && (
                <span className="yl-set__tag">In use</span>
              )}
            </span>
            {one.active && status.name && <span className="yl-set__about">{status.name}</span>}
          </span>
          <span className="yl-set__state" data-high={!one.ok || undefined} role="status">
            {here && <RunningIcon kind="chase" />}
            {here ? 'Switching' : one.ok ? 'Signed in' : 'Sign-in expired'}
          </span>
        </div>
        {!one.active && one.ok && !here && (
          <button
            className="yl-set__btn"
            aria-label={`Use ${one.login}`}
            disabled={switching !== null}
            onClick={() => onUse(one.login)}
          >
            Use
          </button>
        )}
        {/* With none signed in, the row under the accounts says it. */}
        {!one.ok && status.state !== 'signed-out' && (
          <button
            className="yl-set__btn"
            aria-label={`Sign in to ${one.login} again`}
            disabled={switching !== null || signingIn}
            onClick={startGitHubSignIn}
          >
            Sign in
          </button>
        )}
      </div>
    </div>
  )
}

/** What the first row says while there is no account to show. */
function NoAccount({
  read: { status, slow, problem, reading },
  arriving,
  onAgain,
}: {
  read: GitHubRead
  arriving: boolean
  onAgain: () => void
}) {
  if (arriving) return <Under words="Reading your account" />
  if (reading && (!status || status.state === 'failed'))
    return <Under words={slow ? 'Still waiting for GitHub' : 'Looking for your accounts'} />
  const say = (label: string, info: ReactNode, again: boolean) => (
    <SettingRow icon={<GitHubIcon />} label={label} detail={info}>
      {again && (
        <button className="yl-set__btn" disabled={reading} onClick={onAgain}>
          Check again
        </button>
      )}
    </SettingRow>
  )
  if (status?.state === 'no-gh')
    return say(
      'GitHub’s own tool isn’t installed',
      INSTALL ? (
        <>
          In a terminal: <code>{INSTALL}</code>
        </>
      ) : (
        'cli.github.com says how to install it'
      ),
      true,
    )
  if (!status || status.state === 'failed')
    return say('GitHub couldn’t be read', problem || 'No answer came', true)
  return say('Not signed in yet', 'Shows your pull requests and publishes your projects', false)
}

export function GitHub() {
  const prefs = useGitHubPrefs()
  const account = useGitHubAccount()
  const read = useGitHubStatus()
  const { status, reading, problem } = read
  const [switching, setSwitching] = useState<string | null>(null)
  /** Somebody signed in: the tool is asked who. */
  const [arriving, setArriving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    void readGitHub(account).then(() => setArriving(false))
  }, [account])

  const again = () => void readGitHub(account)
  const use = async (login: string) => {
    setSwitching(login)
    setError('')
    const done = await switchGitHub(login)
    if (!done.ok) setError(done.error ?? 'The account couldn’t be switched.')
    // Its row says so until the page can show it.
    else await readGitHub(account + 1)
    setSwitching(null)
  }

  const accounts = status?.accounts ?? []
  const [first, ...others] = accounts
  const signedOutAll = status?.state === 'signed-out' && accounts.length > 0
  const canSignIn = status && status.state !== 'no-gh' && status.state !== 'failed'
  const row = (one: GitHubAccount) =>
    status && (
      <AccountRow
        one={one}
        status={status}
        switching={switching}
        onUse={(login) => void use(login)}
      />
    )

  return (
    <>
      <PageTop title="GitHub">
        <button
          className="yl-tool yl-set__spin"
          aria-label="Check again"
          data-spinning={reading || undefined}
          disabled={reading}
          onClick={again}
        >
          <RefreshIcon />
          <Tip label="Check again" end />
        </button>
      </PageTop>
      <div className="yl-set__sheet" aria-busy={reading}>
        <div className="yl-set__card">
          {first ? row(first) : <NoAccount read={read} arriving={arriving} onAgain={again} />}
          <FoldEach items={others.map((one) => one.login)} keyOf={(login) => login}>
            {(login) => {
              const one = others.find((other) => other.login === login)
              return one ? row(one) : null
            }}
          </FoldEach>
          <Fold>{first && arriving && <Under words="Reading your new account" />}</Fold>
        </div>
        <Fold>
          {canSignIn && (
            <GitHubSignIn
              look="row"
              more={!signedOutAll && accounts.length > 0}
              label={
                signedOutAll
                  ? 'Sign in again'
                  : accounts.length > 0
                    ? 'Add account'
                    : 'Sign in with GitHub'
              }
              onDone={() => {
                setArriving(true)
                void readGitHub(account + 1).then(() => setArriving(false))
              }}
            />
          )}
        </Fold>
      </div>
      <Fold>
        {error && (
          <p className="yl-set__hint yl-set__hint--after yl-set__hint--high" role="alert">
            {error}
          </p>
        )}
      </Fold>
      <Fold>
        {accounts.length > 0 &&
          // One line in one place: what is below stays where it is.
          (problem && !reading ? (
            <p className="yl-set__hint yl-set__hint--after yl-set__hint--high" role="alert">
              {problem.replace(/[.\s]+$/, '')}. What stands here is from before.
            </p>
          ) : (
            <p className="yl-set__hint yl-set__hint--after">
              To sign out, run <code>gh auth logout</code>.
            </p>
          ))}
      </Fold>

      <Heading title="Pull requests" />
      <div className="yl-set__sheet">
        <div className="yl-set__card">
          <Toggle
            icon={<PullRequestIcon />}
            label="Show drafts"
            info="Pull requests that aren’t ready for review yet"
            on={prefs.drafts}
            onChange={(on) => setGitHubPrefs({ drafts: on })}
          />
          <Toggle
            icon={<ProjectIcon />}
            label="Only from your projects"
            info="Hides the ones of repositories you haven’t opened here"
            on={prefs.onlyOpened}
            onChange={(on) => setGitHubPrefs({ onlyOpened: on })}
          />
        </div>
      </div>
    </>
  )
}
