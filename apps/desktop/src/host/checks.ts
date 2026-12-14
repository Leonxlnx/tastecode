/**
 * The last lines of a failed check's log, for "Fix CI" (`prs.log`): the window hands them to
 * the chat's agent as plain text, with the check's name and page, so any agent can start on
 * the failure without fetching anything first.
 *
 * Only a GitHub Actions job has a log GitHub hands out; its page names the job
 * (`https://github.com/<owner>/<name>/actions/runs/<run>/job/<job>`). The log is read through
 * the GitHub CLI, signed in as you, from the job's own log (`gh api
 * repos/<owner>/<name>/actions/jobs/<job>/logs`), which is there as soon as the job has
 * finished, while the rest of its run still goes on. A job's log can run to megabytes: only
 * its end is kept while it streams in. Nothing is written anywhere.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { locate, startTool, stopTool, type Tool } from './tools'

/** How many of the log's last lines go to the agent, and at most how many characters. */
export const LOG_LINES = 60
export const LOG_CHARS = 6000
/** A longer line (a test reporter's annotation can run to thousands of characters) is cut,
    so one line doesn't crowd out the rest. */
export const LINE_CHARS = 300
/** What is kept of the log while it streams in: far more than the lines that go. */
const KEEP_CHARS = 256 * 1024
const TIMEOUT_MS = 45_000

export const CHECK_WORDS = {
  noGh: 'The GitHub CLI isn’t installed.',
  notJob: 'Only a GitHub Actions job has a log to read here.',
  noAnswer: 'GitHub didn’t answer.',
  empty: 'Its log is empty.',
} as const

const JOB =
  /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/actions\/runs\/(\d+)\/job\/(\d+)(?:[/?#]|$)/

/** The repository and job a check's page names, or null for a page that isn't a job's. */
export function jobOf(url: string): { repo: string; job: string } | null {
  const match = JOB.exec(url)
  if (!match) return null
  const [, owner = '', name = '', , job = ''] = match
  if ([owner, name].some((part) => part === '.' || part === '..')) return null
  return { repo: `${owner}/${name}`, job }
}

/** A line of a job's log as GitHub stores it: an optional `job<TAB>step<TAB>` (what `gh run
    view --log` prints), a byte-order mark where a step starts, then the time. */
const STAMP = /^(?:[^\t\n]*\t[^\t\n]*\t)?\uFEFF?\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z ?/
// oxlint-disable-next-line no-control-regex -- A log's terminal colours start with ESC.
const COLOUR = /\u001b\[[0-9;?]*[ -/]*[@-~]/g

/**
 * The end of a job's log as the agent should read it: GitHub's timestamps and terminal
 * colours out, its group markers out, its error and warning marks as words. It ends at the
 * last error GitHub marked (the step that failed says so last, before the job's clean-up
 * steps), else at the log's end; at most `lines` lines and `chars` characters, whole lines,
 * each cut at `LINE_CHARS`.
 */
export function logTail(raw: string, lines = LOG_LINES, chars = LOG_CHARS): string {
  const all: { text: string; error: boolean }[] = []
  for (const line of raw.split(/\r?\n/)) {
    let text = line
      .replace(/^\uFEFF/, '')
      .replace(STAMP, '')
      .replace(COLOUR, '')
      .trimEnd()
    if (text.startsWith('##[endgroup]')) continue
    const error = text.startsWith('##[error]')
    text = text
      .replace(/^##\[group\]/, '')
      .replace(/^##\[error\]/, 'Error: ')
      .replace(/^##\[warning\]/, 'Warning: ')
      .replace(/^##\[(?:notice|debug|command)\]/, '')
    if (text.length > LINE_CHARS) text = `${text.slice(0, LINE_CHARS - 1)}…`
    all.push({ text, error })
  }
  let end = all.length
  for (let at = all.length - 1; at >= 0; at--) {
    if (all[at]!.error) {
      end = at + 1
      break
    }
  }
  const picked = all.slice(Math.max(0, end - lines), end).map((line) => line.text)
  while (picked.length && !picked[0]!.trim()) picked.shift()
  while (picked.length && !picked.at(-1)!.trim()) picked.pop()
  let size = picked.reduce((sum, line) => sum + line.length + 1, 0)
  while (picked.length > 1 && size > chars) size -= picked.shift()!.length + 1
  const text = picked.join('\n')
  return text.length > chars ? text.slice(-chars) : text
}

/** What reading a tool's output came to: its exit code (null: it couldn't run or took too
    long), the end of what it printed, and the end of what it said on stderr. */
export type Tail = { code: number | null; tail: string; said: string }

/** Runs a tool to its end, keeping only the last `keep` characters of what it prints. */
export function readTail(
  tool: Tool,
  args: string[],
  keep = KEEP_CHARS,
  timeout = TIMEOUT_MS,
): Promise<Tail> {
  return new Promise((done) => {
    let child: ChildProcessWithoutNullStreams
    try {
      child = startTool(tool, args, { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' })
    } catch {
      done({ code: null, tail: '', said: '' })
      return
    }
    let tail = ''
    let said = ''
    let late = false
    const timer = setTimeout(() => {
      late = true
      stopTool(child)
    }, timeout)
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      tail += chunk
      if (tail.length > keep * 2) tail = tail.slice(-keep)
    })
    child.stderr.on('data', (chunk: string) => {
      said = (said + chunk).slice(-4000)
    })
    child.stdin.on('error', () => {})
    child.stdin.end()
    let settled = false
    const finish = (code: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done({ code: late ? null : code, tail: tail.slice(-keep), said })
    }
    child.on('error', () => finish(null))
    child.on('close', (code) => finish(code))
  })
}

const lastLine = (said: string) =>
  said
    .trim()
    .split('\n')
    .pop()
    ?.replace(/^(?:error|gh):\s*/i, '')
    .trim()
    .slice(0, 200) ?? ''

/** The last lines of the log of the job a failed check's page names, or why there are none. */
export async function checkLog(
  url: string,
  deps: {
    find?: (name: string) => Promise<Tool | null>
    read?: (tool: Tool, args: string[]) => Promise<Tail>
  } = {},
): Promise<{ text?: string; error?: string }> {
  const target = typeof url === 'string' ? jobOf(url) : null
  if (!target) return { error: CHECK_WORDS.notJob }
  const gh = await (deps.find ?? locate)('gh')
  if (!gh) return { error: CHECK_WORDS.noGh }
  const read = deps.read ?? ((tool, args) => readTail(tool, args))
  const done = await read(gh, ['api', `repos/${target.repo}/actions/jobs/${target.job}/logs`])
  if (done.code !== 0) return { error: lastLine(done.said) || CHECK_WORDS.noAnswer }
  const text = logTail(done.tail)
  return text ? { text } : { error: CHECK_WORDS.empty }
}
