/**
 * Servers many people add, to pick instead of writing their name and address (Settings ›
 * Connections, its form). Each is at the address its maker gives for it; all but the last take
 * a sign-in in the browser, which the agent asks for. One that needs a key of your own is left
 * out: there is nowhere to give it one here.
 */
import { connectionMark } from '../../brands'
import { ProviderLogo } from '../../ProviderLogo'

export type Known = { name: string; target: string }

export const KNOWN: readonly Known[] = [
  { name: 'Notion', target: 'https://mcp.notion.com/mcp' },
  { name: 'Linear', target: 'https://mcp.linear.app/mcp' },
  { name: 'Figma', target: 'https://mcp.figma.com/mcp' },
  { name: 'Supabase', target: 'https://mcp.supabase.com/mcp' },
  { name: 'Vercel', target: 'https://mcp.vercel.com' },
  { name: 'Stripe', target: 'https://mcp.stripe.com' },
  { name: 'Sentry', target: 'https://mcp.sentry.dev/mcp' },
  { name: 'Atlassian', target: 'https://mcp.atlassian.com/v1/mcp' },
  { name: 'Canva', target: 'https://mcp.canva.com/mcp' },
  { name: 'Webflow', target: 'https://mcp.webflow.com/mcp' },
  { name: 'Cloudflare', target: 'https://mcp.cloudflare.com/mcp' },
  { name: 'Hugging Face', target: 'https://huggingface.co/mcp' },
  { name: 'Playwright', target: 'npx @playwright/mcp@latest' },
]

/** Those that aren't there yet, by their name or where they answer. */
export const knownLeft = (servers: readonly { name: string; detail?: string }[]): Known[] =>
  KNOWN.filter(
    ({ name, target }) =>
      !servers.some(
        (server) =>
          server.name.toLowerCase() === name.toLowerCase() ||
          (server.detail !== undefined && target.startsWith(`https://${server.detail}`)),
      ),
  )

export function KnownOnes({ of, onPick }: { of: readonly Known[]; onPick: (one: Known) => void }) {
  return (
    <div className="f-mcp-known" role="group" aria-label="Pick a known one">
      {of.map((one) => (
        <button
          key={one.name}
          type="button"
          className="yl-set__btn f-mcp-known__one"
          onClick={() => onPick(one)}
        >
          <ProviderLogo src={connectionMark({ name: one.name, address: one.target })} />
          {one.name}
        </button>
      ))}
    </div>
  )
}
