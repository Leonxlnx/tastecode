import { readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { companyOf } from './company-marks'

describe('whose mark stands beside a connection', () => {
  it.each([
    ['notes', 'mcp.notion.com', 'notion'],
    ['work', 'https://api.githubcopilot.com/mcp/', 'github'],
    ['errors', 'mcp.sentry.dev', 'sentry'],
    ['My models', 'https://api.deepseek.com/v1', 'deepseek'],
    ['My models', 'https://generativelanguage.googleapis.com/v1beta', 'gemini'],
  ])('goes by the address: %s at %s', (name, address, mark) => {
    expect(companyOf({ name, address })).toBe(mark)
  })

  it.each([
    ['github', 'github'],
    ['claude.ai Google Drive', 'google-drive'],
    ['chrome-devtools', 'chrome'],
    ['plugin:sentry:sentry', 'sentry'],
    ['postgres_local', 'postgresql'],
  ])('goes by the name where no address is said: %s', (name, mark) => {
    expect(companyOf({ name })).toBe(mark)
  })

  it('goes by the name for one that answers on this computer', () => {
    expect(companyOf({ name: 'Ollama', address: 'http://127.0.0.1:11434/v1' })).toBe('ollama')
    expect(companyOf({ name: 'Ollama', address: 'http://localhost:11434/v1' })).toBe('ollama')
  })

  it('gives nobody’s mark to a server that only borrows the name', () => {
    expect(companyOf({ name: 'github', address: 'github.com.example.org' })).toBeUndefined()
    expect(companyOf({ name: 'github', address: 'https://mcp.example.org' })).toBeUndefined()
    expect(companyOf({ name: 'notion', address: 'notnotion.com' })).toBeUndefined()
    expect(companyOf({ name: 'github', address: 'not an address' })).toBeUndefined()
  })

  it('tells one maker’s products at the same address apart by name, and guesses none', () => {
    const address = 'mcp.googleapis.com'
    expect(companyOf({ name: 'Gmail', address })).toBe('gmail')
    expect(companyOf({ name: 'Google Calendar', address })).toBe('google-calendar')
    expect(companyOf({ name: 'maps', address })).toBeUndefined()
  })

  it('knows nothing of a name that only holds another', () => {
    expect(companyOf({ name: 'nonlinear-solver' })).toBeUndefined()
    expect(companyOf({ name: 'my-tools' })).toBeUndefined()
  })

  it('names only marks there is a picture of', () => {
    const files = readdirSync(path.join(import.meta.dirname, '../../assets/brands')).map(
      (file) => file.split('.')[0]!,
    )
    const own = ['openai', 'anthropic', 'grok']
    const marks = [
      ...'github gitlab atlassian linear notion figma slack discord stripe paypal shopify'.split(
        ' ',
      ),
      ...'supabase neon postgres mongodb redis prisma cloudflare vercel netlify railway'.split(' '),
      ...'azure docker sentry datadog grafana posthog asana trello clickup dropbox canva'.split(
        ' ',
      ),
      ...'framer webflow gmail gdrive gcal chrome playwright firecrawl exa tavily brave'.split(' '),
      ...'n8n obsidian elevenlabs huggingface openai anthropic xai gemini mistral'.split(' '),
      ...'openrouter deepseek kimi zai qwen minimax groq together-ai fireworks-ai'.split(' '),
      ...'cerebras perplexity cohere nvidia ollama lmstudio'.split(' '),
    ].map((name) => companyOf({ name }))
    for (const mark of marks) expect([...files, ...own]).toContain(mark)
  })
})
