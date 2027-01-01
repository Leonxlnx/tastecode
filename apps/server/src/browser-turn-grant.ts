import type { ApprovalRequest } from '@harness/contracts'

/**
 * One card per turn for the app's own Browser. In "Ask first" an agent asked before every
 * Browser step: five cards to open a page and click twice. A yes to a Browser card now also
 * allows the turn's further LOOKING steps on that card's site: click, scroll, reading the
 * page's text, a screenshot, the console. The grant is (chat, turn, site) and nothing wider.
 *
 * What still asks, every time:
 * - opening or navigating to an address, also on the allowed site: an address carries text of
 *   the agent's choosing (`/search?q=<anything>`, and through a redirect on that site to any
 *   other), so it is typing by another name;
 * - typing into a page;
 * - any step while the page's site is not known for sure: before the first page, while a
 *   click, open or navigate is still running, after a click whose answer gave no address (the
 *   desktop answers a click once a navigation it started has committed, and gives no address
 *   when that did not happen in time), and after a step that failed;
 * - a step while the page shows another site than the one allowed;
 * - an ask that comes back after it was allowed without a card: the agent did not take that
 *   answer, and the same one again would only go round;
 * - anything once the turn has ended, after a no to any Browser card of the turn, and every
 *   tool that is not the app's Browser.
 * Downloads, file uploads and a page's own permission prompts are not tools an agent calls:
 * the Browser handles them itself and this grant never answers them.
 *
 * The site is the page's origin (scheme, host and port): http and https, two ports and two
 * subdomains are different sites.
 */

/** The app's own Browser tools, in each form an engine names them (`items.ts` `ownTool`). */
const BROWSER_TOOL =
  /^(?:mcp__tastecode__|tastecode[._])(browser_(?:open|navigate|click|type|scroll|read_text|screenshot|console))$/

/** The steps a turn's yes covers: none of them sends text of the agent's choosing anywhere. */
const COVERED = new Set([
  'browser_click',
  'browser_scroll',
  'browser_read_text',
  'browser_screenshot',
  'browser_console',
])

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
type Ask = { threadId: string; turnId: string | undefined; tool: string; site: string | undefined }

/** The last line of an ask whose yes extends to the turn: the site, after this mark. */
export const BROWSER_TURN_SITE = '@turn-site '

/** What a card about a Browser step can say about the turn's yes. */
export type BrowserCardScope = { site: string }

export class BrowserTurnGrants {
  /** The allowed (turn, site) of each chat. */
  readonly #grants = new Map<string, Grant>()
  /** The site each chat's Browser shows, while it is known for sure. */
  readonly #shown = new Map<string, string>()
  /** Browser asks waiting for the user, by approval id. */
  readonly #asks = new Map<string, Ask>()
  /** The asks the grant covered, by approval id, with their chat. */
  readonly #covered = new Map<string, string>()

  /** The site a yes to this ask would allow, when it would allow one. */
  #grantSite(threadId: string, turnId: string | undefined, ask: BrowserAsk): string | undefined {
    if (!turnId) return undefined
    // A yes to an open lets the turn look around the site it opens, not open anything else.
    if (ask.tool === 'browser_open' || ask.tool === 'browser_navigate')
      return siteOf(ask.args['url'])
    return COVERED.has(ask.tool) ? this.#shown.get(threadId) : undefined
  }

  /**
   * Whether this ask is covered by the turn's grant and may be allowed without a card. Every
   * other Browser ask is remembered, so the user's answer to its card opens or closes the grant.
   */
  covers(threadId: string, turnId: string | undefined, request: ApprovalRequest): boolean {
    const ask = browserAsk(request)
    if (!ask) return false
    const site = this.#shown.get(threadId)
    const grant = this.#grants.get(threadId)
    if (
      turnId &&
      COVERED.has(ask.tool) &&
      site &&
      grant &&
      grant.turnId === turnId &&
      grant.site === site &&
      this.#covered.get(request.id) !== threadId
    ) {
      this.#covered.set(request.id, threadId)
      return true
    }
    this.#asks.set(request.id, {
      threadId,
      turnId,
      tool: ask.tool,
      site: this.#grantSite(threadId, turnId, ask),
    })
    return false
  }

  /** Another ask that needs no card, a ping's: true the first time, as an ask that comes back is
      shown (see above). */
  first(threadId: string, approvalId: string): boolean {
    if (this.#covered.get(approvalId) === threadId) return false
    this.#covered.set(approvalId, threadId)
    return true
  }

  /** The site a yes to this waiting card would allow for the rest of its turn, if any. */
  scope(approvalId: string): BrowserCardScope | undefined {
    const site = this.#asks.get(approvalId)?.site
    return site ? { site } : undefined
  }

  /**
   * The user answered an ask. A yes to a Browser card opens the grant for its turn and site;
   * a no to ANY Browser card, typing and opens included, closes the chat's grant.
   */
  answered(threadId: string, approvalId: string, approved: boolean): void {
    const ask = this.#asks.get(approvalId)
    this.#asks.delete(approvalId)
    if (!ask || ask.threadId !== threadId) return
    if (!approved) {
      this.#grants.delete(threadId)
      return
    }
    if (ask.site && ask.turnId) this.#grants.set(threadId, { turnId: ask.turnId, site: ask.site })
  }

  /** A Browser step starts. One that may move the page (a click, an open, a navigate) makes
      the site unknown until its answer says where the page is: an ask judged while it runs
      (an engine's parallel calls) asks. */
  starting(threadId: string, action: string): void {
    if (action === 'click' || action === 'open' || action === 'navigate')
      this.#shown.delete(threadId)
  }

  /**
   * A Browser step answered, with the page address its answer read. An open or navigate waits
   * for its page to load, and a click for a navigation it started to commit (the desktop's
   * settledPage), so their address is where the page is: it becomes the known site (another
   * site than the allowed one, then, and the next step asks). A click answered without an
   * address leaves it unknown. Any other step that reports another site than the one known
   * makes it unknown.
   */
  saw(threadId: string, action: string, url: unknown): void {
    // One Browser view can serve more than one chat (a page tab switched to another chat), so
    // a step of this chat may have moved what another chat last saw: theirs is unknown now.
    for (const other of this.#shown.keys()) if (other !== threadId) this.#shown.delete(other)
    const site = siteOf(url)
    if (action === 'open' || action === 'navigate' || action === 'click') {
      if (site) this.#shown.set(threadId, site)
      else this.#shown.delete(threadId)
      return
    }
    if (site !== this.#shown.get(threadId)) this.#shown.delete(threadId)
  }

  /** The turn ended: its grant ends with it. */
  ended(threadId: string): void {
    this.#grants.delete(threadId)
    for (const [id, ask] of this.#asks) if (ask.threadId === threadId) this.#asks.delete(id)
    for (const [id, chat] of this.#covered) if (chat === threadId) this.#covered.delete(id)
  }
}
