/**
 * Whose mark stands beside a connection: found by the address it calls, or by its name where
 * there is no address to go by. The keys are the names of the marks in assets/brands (and of
 * the agents' own marks). Pure, so the engine and the settings pages ask the same table.
 */
type Company = {
  /** The names it goes by, in small letters with a dash between words. */
  names?: readonly string[]
  /** The addresses that are its own, with everything under them. */
  hosts?: readonly string[]
}

const COMPANIES = Object.entries<Company>({
  github: { names: ['github'], hosts: ['github.com', 'githubcopilot.com'] },
  gitlab: { names: ['gitlab'], hosts: ['gitlab.com'] },
  atlassian: {
    names: ['atlassian', 'jira', 'confluence', 'bitbucket'],
    hosts: ['atlassian.com', 'atlassian.net', 'bitbucket.org'],
  },
  linear: { names: ['linear'], hosts: ['linear.app'] },
  notion: { names: ['notion'], hosts: ['notion.com', 'notion.so'] },
  figma: { names: ['figma'], hosts: ['figma.com'] },
  slack: { names: ['slack'], hosts: ['slack.com'] },
  discord: { names: ['discord'], hosts: ['discord.com'] },
  stripe: { names: ['stripe'], hosts: ['stripe.com'] },
  paypal: { names: ['paypal'], hosts: ['paypal.com'] },
  shopify: { names: ['shopify'], hosts: ['shopify.com', 'shopify.dev'] },
  supabase: { names: ['supabase'], hosts: ['supabase.com', 'supabase.co'] },
  neon: { names: ['neon'], hosts: ['neon.tech', 'neon.com'] },
  postgresql: { names: ['postgresql', 'postgres'] },
  mongodb: { names: ['mongodb', 'mongo'], hosts: ['mongodb.com'] },
  redis: { names: ['redis'], hosts: ['redis.io', 'redis.com'] },
  prisma: { names: ['prisma'], hosts: ['prisma.io'] },
  cloudflare: { names: ['cloudflare'], hosts: ['cloudflare.com'] },
  vercel: { names: ['vercel'], hosts: ['vercel.com'] },
  netlify: { names: ['netlify'], hosts: ['netlify.com'] },
  railway: { names: ['railway'], hosts: ['railway.com', 'railway.app'] },
  azure: { names: ['azure'], hosts: ['azure.com'] },
  docker: { names: ['docker'], hosts: ['docker.com'] },
  sentry: { names: ['sentry'], hosts: ['sentry.io', 'sentry.dev'] },
  datadog: { names: ['datadog'], hosts: ['datadoghq.com', 'datadoghq.eu'] },
  grafana: { names: ['grafana'], hosts: ['grafana.com', 'grafana.net'] },
  posthog: { names: ['posthog'], hosts: ['posthog.com'] },
  asana: { names: ['asana'], hosts: ['asana.com'] },
  trello: { names: ['trello'], hosts: ['trello.com'] },
  clickup: { names: ['clickup'], hosts: ['clickup.com'] },
  dropbox: { names: ['dropbox'], hosts: ['dropbox.com'] },
  canva: { names: ['canva'], hosts: ['canva.com'] },
  framer: { names: ['framer'], hosts: ['framer.com'] },
  webflow: { names: ['webflow'], hosts: ['webflow.com'] },
  gmail: { names: ['gmail', 'google-mail'], hosts: ['googleapis.com', 'google.com'] },
  'google-drive': {
    names: ['google-drive', 'gdrive'],
    hosts: ['googleapis.com', 'google.com'],
  },
  'google-calendar': {
    names: ['google-calendar', 'gcal'],
    hosts: ['googleapis.com', 'google.com'],
  },
  chrome: { names: ['chrome', 'google-chrome', 'chrome-devtools'] },
  playwright: { names: ['playwright'], hosts: ['playwright.dev'] },
  firecrawl: { names: ['firecrawl'], hosts: ['firecrawl.dev'] },
  exa: { names: ['exa'], hosts: ['exa.ai'] },
  tavily: { names: ['tavily'], hosts: ['tavily.com'] },
  brave: { names: ['brave', 'brave-search'], hosts: ['brave.com'] },
  n8n: { names: ['n8n'], hosts: ['n8n.io', 'n8n.cloud'] },
  obsidian: { names: ['obsidian'], hosts: ['obsidian.md'] },
  elevenlabs: { names: ['elevenlabs'], hosts: ['elevenlabs.io'] },
  'hugging-face': {
    names: ['hugging-face', 'huggingface'],
    hosts: ['huggingface.co', 'hf.co'],
  },
  openai: { names: ['openai'], hosts: ['openai.com'] },
  anthropic: { names: ['anthropic'], hosts: ['anthropic.com', 'claude.com'] },
  grok: { names: ['xai', 'grok'], hosts: ['x.ai'] },
  gemini: { names: ['gemini'], hosts: ['generativelanguage.googleapis.com'] },
  vibe: { names: ['mistral'], hosts: ['mistral.ai'] },
  openrouter: { names: ['openrouter'], hosts: ['openrouter.ai'] },
  deepseek: { names: ['deepseek'], hosts: ['deepseek.com'] },
  kimi: { names: ['kimi', 'moonshot'], hosts: ['moonshot.ai', 'moonshot.cn', 'kimi.com'] },
  zai: { names: ['zai', 'z-ai'], hosts: ['z.ai', 'bigmodel.cn'] },
  qwen: {
    names: ['qwen'],
    hosts: ['qwen.ai', 'dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'],
  },
  minimax: { names: ['minimax'], hosts: ['minimax.io', 'minimaxi.com'] },
  groq: { names: ['groq'], hosts: ['groq.com'] },
  together: { names: ['together-ai'], hosts: ['together.ai', 'together.xyz'] },
  fireworks: { names: ['fireworks-ai'], hosts: ['fireworks.ai'] },
  cerebras: { names: ['cerebras'], hosts: ['cerebras.ai'] },
  perplexity: { names: ['perplexity'], hosts: ['perplexity.ai'] },
  cohere: { names: ['cohere'], hosts: ['cohere.com', 'cohere.ai'] },
  nvidia: { names: ['nvidia'], hosts: ['nvidia.com'] },
  ollama: { names: ['ollama'], hosts: ['ollama.com'] },
  lmstudio: { names: ['lmstudio', 'lm-studio'], hosts: ['lmstudio.ai'] },
})

const LOCAL = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0|[^.]+\.local)$/

/** The host of an address or of what a page shows of one ("mcp.notion.com:443"). */
const hostOf = (address: string): string => {
  const at = address.trim().toLowerCase()
  try {
    return new URL(/^[a-z][a-z\d+.-]*:\/\//.test(at) ? at : `https://${at}`).hostname
  } catch {
    return ''
  }
}

const isAt = (host: string, home: string) => host === home || host.endsWith(`.${home}`)

/** Whose address this is; the longest of the addresses it is under decides. */
function atHost(host: string): string[] {
  let found: string[] = []
  let long = 0
  for (const [mark, { hosts = [] }] of COMPANIES)
    for (const home of hosts)
      if (isAt(host, home) && home.length >= long) {
        found = home.length > long ? [mark] : [...found, mark]
        long = home.length
      }
  return found
}

/** Whose name this is: a whole word of it, or two in a row ("google-drive"). */
function byName(name: string): string | undefined {
  const words = name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  const said = new Set([...words, ...words.slice(1).map((word, at) => `${words[at]}-${word}`)])
  // Two words say more than one: "chrome-devtools" before "chrome", "google-drive" before "drive".
  let best: string | undefined
  let long = 0
  for (const [mark, { names = [] }] of COMPANIES)
    for (const one of names)
      if (said.has(one) && one.length > long) {
        best = mark
        long = one.length
      }
  return best
}

/**
 * The mark of the company a connection reaches; undefined where it isn't known. An address is
 * believed over a name: a server that calls itself GitHub and answers somewhere else gets no
 * GitHub mark. The name counts for one that runs on this computer, or whose address isn't said.
 */
export function companyOf({ name, address }: { name: string; address?: string | undefined }) {
  const host = address ? hostOf(address) : ''
  if (address && !LOCAL.test(host)) {
    const homes = atHost(host)
    // One company with several products at one address (Google): its name says which.
    if (homes.length > 1) return homes.find((mark) => mark === byName(name))
    return homes[0]
  }
  return byName(name)
}
