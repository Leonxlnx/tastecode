import type { ApprovalRequest } from '@harness/contracts'

/**
 * One card per turn for the app's own Browser. In "Ask first" an agent asks before every
 * Browser action, so opening a page and clicking twice took five cards. Allowing the first
 * Browser action of a turn now also allows the further Browser actions of that turn on the
 * same site: the grant is (chat, turn, site) and nothing wider.
 *
 * What still asks: typing into a page (it sends text of the agent's choosing to the site), a
 * Browser action on another site (an open or navigate to another origin, or
 * any action while the page shown is on another origin, as the last Browser answer reported
 * it), anything once the turn has ended, every tool that is not the app's Browser. Downloads,
 * file uploads and a page's own permission prompts are not Browser tools an agent calls: the
 * Browser handles them itself, and this grant never answers them. "Always this session" keeps
 * what it did before (the agent's own remembered permission); this only adds the turn grant.
 *
 * The site is the page's origin (scheme, host and port), so http and https, two ports and two
 * subdomains are different sites.
 */

/** The app's own Browser tools, in each form an engine names them (`items.ts` `ownTool`). */
const BROWSER_TOOL =
  /^(?:mcp__tastecode__|tastecode[._])(browser_(?:open|navigate|click|type|scroll|read_text|screenshot|console))$/

export type BrowserAsk = { tool: string; args: Record<string, unknown> }

/**
 * The Browser call an ask is about, when it is one: the ask names its call as the call's row
 * does (the tool's id alone on the first line, its input as the last JSON line).
 */
export function browserAsk(request: ApprovalRequest): BrowserAsk | undefined {
  if (request.kind !== 'permissions') return undefined
  const lines = (request.reason ?? '').split('\n')
  const tool = BROWSER_TOOL.exec(lines[0]?.trim() ?? '')?.[1]
  if (!tool) return undefined
  for (let index = lines.length - 1; index > 0; index -= 1) {
    const line = lines[index]!.trim()
    if (!line.startsWith('{')) continue
    try {
      const args: unknown = JSON.parse(line)
      if (args && typeof args === 'object' && !Array.isArray(args))
        return { tool, args: args as Record<string, unknown> }
    } catch {
      // Not the input line; the tool's description can hold braces.
    }
  }
  return { tool, args: {} }
}

/** A page address's site (its origin), or undefined when it is not an http(s) address. */
export function siteOf(url: unknown): string | undefined {
  if (typeof url !== 'string') return undefined
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined
  } catch {
    return undefined
  }
}

type Grant = { turnId: string; site: string }

export class BrowserTurnGrants {
  /** The allowed (turn, site) of each chat. */
  readonly #grants = new Map<string, Grant>()
  /** The site of the page each chat's Browser showed at its last answer. */
  readonly #shown = new Map<string, string>()
  /** Browser asks waiting for the user: their turn and site, by approval id. */
  readonly #asks = new Map<string, { threadId: string; turnId: string; site: string }>()

  /** The site an ask's action works on: where it goes, or the page shown now. */
  #siteFor(threadId: string, ask: BrowserAsk): string | undefined {
    if (ask.tool === 'browser_open' || ask.tool === 'browser_navigate')
      return siteOf(ask.args['url'])
    return this.#shown.get(threadId)
  }

  /**
   * Whether this ask is covered by the turn's grant and may be allowed without a card. An ask
   * that is not covered is remembered (when it is a Browser ask with a known site), so the
   * user's yes to it can open the grant.
   */
  covers(threadId: string, turnId: string | undefined, request: ApprovalRequest): boolean {
    const ask = browserAsk(request)
    if (!ask || !turnId) return false
    // Typing sends text of the agent's choosing to the page: it asks every time.
    if (ask.tool === 'browser_type') return false
    const site = this.#siteFor(threadId, ask)
    if (!site) return false
    const grant = this.#grants.get(threadId)
    if (grant && grant.turnId === turnId && grant.site === site) return true
    this.#asks.set(request.id, { threadId, turnId, site })
    return false
  }

  /** The user answered an ask; a yes to a Browser ask opens the grant for its turn and site. */
  answered(threadId: string, approvalId: string, approved: boolean): void {
    const ask = this.#asks.get(approvalId)
    this.#asks.delete(approvalId)
    if (!ask || ask.threadId !== threadId) return
    if (approved) this.#grants.set(threadId, { turnId: ask.turnId, site: ask.site })
    // A no closes any grant of this turn: the user just refused a Browser step.
    else if (this.#grants.get(threadId)?.turnId === ask.turnId) this.#grants.delete(threadId)
  }

  /** A Browser answer reported the page it ended on. */
  saw(threadId: string, url: unknown): void {
    const site = siteOf(url)
    if (site) this.#shown.set(threadId, site)
    else this.#shown.delete(threadId)
  }

  /** The turn ended: its grant ends with it. */
  ended(threadId: string): void {
    this.#grants.delete(threadId)
    for (const [id, ask] of this.#asks) if (ask.threadId === threadId) this.#asks.delete(id)
  }

  forget(threadId: string): void {
    this.ended(threadId)
    this.#shown.delete(threadId)
  }
}
