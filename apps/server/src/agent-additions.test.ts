import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * What Syntax adds to every agent session: the instructions it starts with and the
 * definitions of its own MCP tools, which ride in every request. Each must stay
 * under a budget and be the same bytes on another day and in another process, so a
 * provider's prompt cache keeps hitting. A change that grows them raises a cap here
 * on purpose; a saving lowers it.
 */

/** Characters, today's sizes. */
const BUDGET = {
  replyStyle: 1_189,
  visualFormat: 1_124,
  subagent: 388,
  catalogPerSkill: 160,
  /** The lines of the skills packages/default-skills ships (five since cinetic v3). */
  catalogShipped: 324,
  toolsAgent: 3_606,
  toolsBrowser: 8_272,
  toolsComputer: 12_460,
  /** The tools a client that honours anthropic/alwaysLoad loads upfront (Claude Code). */
  toolsAlwaysLoaded: 1_560,
}

type Modules = {
  reply: typeof import('./reply-style.js')
  visual: typeof import('./visual-format.js')
  subagent: typeof import('./subagent-broker.js')
  skills: typeof import('./default-skills.js')
  tools: typeof import('./agent-tools-mcp.js')
}

/** Fresh module instances, so a text built at import time is built again. */
async function load(): Promise<Modules> {
  vi.resetModules()
  return {
    reply: await import('./reply-style.js'),
    visual: await import('./visual-format.js'),
    subagent: await import('./subagent-broker.js'),
    skills: await import('./default-skills.js'),
    tools: await import('./agent-tools-mcp.js'),
  }
}

function post(url: string, body: string, authorization: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json', authorization } },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks).toString()))
      },
    )
    outgoing.on('error', reject)
    outgoing.end(body)
  })
}

/** The tools/list answer exactly as an agent receives it. */
async function toolsList(
  modules: Modules,
  { browser = false, computer = false }: { browser?: boolean; computer?: boolean } = {},
): Promise<string> {
  const broker = {
    listModels: async () => ({}),
    start: async () => ({}),
    wait: async () => ({}),
    stop: async () => ({}),
    usageLimits: async () => ({}),
  }
  const endpoint = new modules.tools.AgentToolsEndpoint(
    broker,
    browser ? { run: async () => ({ ok: true }) as never } : undefined,
    computer ? { offered: () => true, run: async () => ({}) as never } : undefined,
  )
  try {
    const url = await endpoint.url()
    const grant = endpoint.grant()
    grant.bind('budget-chat')
    const body = await post(
      url,
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      grant.authorization,
    )
    return JSON.stringify(JSON.parse(body).result)
  } finally {
    await endpoint.close()
  }
}

/** A bundle of two skills, or of the given ones, as the packaged app lays it out. */
function bundle(
  skills: ReadonlyArray<{ folder: string; summary: string }> = [
    { folder: 'alpha', summary: 'first test skill' },
    { folder: 'beta', summary: 'second test skill' },
  ],
): string {
  const root = mkdtempSync(path.join(tmpdir(), 'harness-budget-skills-'))
  folders.push(root)
  writeFileSync(path.join(root, 'skills.json'), JSON.stringify({ skills }))
  for (const { folder } of skills) {
    mkdirSync(path.join(root, 'skills', folder), { recursive: true })
    writeFileSync(
      path.join(root, 'skills', folder, 'SKILL.md'),
      `---\nname: ${folder}\ndescription: A skill used by the budget test.\n---\n# ${folder}\n`,
    )
  }
  return root
}

const folders: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

/** Everything an agent reads from Syntax at a session start, by piece. */
async function snapshot(root: string) {
  const modules = await load()
  const catalog = modules.skills.loadDefaultSkills(root)
  return {
    replyStyle: modules.reply.REPLY_STYLE_INSTRUCTIONS,
    visualFormat: modules.visual.VISUAL_FORMAT_INSTRUCTIONS,
    subagent: modules.subagent.SUBAGENT_INSTRUCTIONS,
    catalog: catalog.catalog,
    creatify: catalog.creatify,
    toolsAgent: await toolsList(modules),
    toolsBrowser: await toolsList(modules, { browser: true }),
    toolsComputer: await toolsList(modules, { browser: true, computer: true }),
  }
}

describe('what Syntax adds to every agent session', () => {
  it('stays within its budget', async () => {
    const root = bundle()
    const added = await snapshot(root)
    expect(added.replyStyle.length).toBeLessThanOrEqual(BUDGET.replyStyle)
    expect(added.visualFormat.length).toBeLessThanOrEqual(BUDGET.visualFormat)
    expect(added.subagent.length).toBeLessThanOrEqual(BUDGET.subagent)
    // The catalog names the folder once and gives each skill one line.
    const catalogLines = added.catalog.split('\n').slice(1)
    expect(catalogLines).toHaveLength(2)
    for (const line of catalogLines) expect(line.length).toBeLessThanOrEqual(BUDGET.catalogPerSkill)
    expect(added.toolsAgent.length).toBeLessThanOrEqual(BUDGET.toolsAgent)
    expect(added.toolsBrowser.length).toBeLessThanOrEqual(BUDGET.toolsBrowser)
    expect(added.toolsComputer.length).toBeLessThanOrEqual(BUDGET.toolsComputer)
  })

  it('keeps the catalog of the skills it ships within its budget', async () => {
    const manifest = JSON.parse(
      readFileSync(
        fileURLToPath(new URL('../../../packages/default-skills/skills.json', import.meta.url)),
        'utf8',
      ),
    ) as { skills: Array<{ folder: string; summary: string }> }
    const added = await snapshot(bundle(manifest.skills))
    const catalogLines = added.catalog.split('\n').slice(1)
    expect(catalogLines).toHaveLength(manifest.skills.length)
    for (const line of catalogLines) expect(line.length).toBeLessThanOrEqual(BUDGET.catalogPerSkill)
    expect(catalogLines.join('\n').length).toBeLessThanOrEqual(BUDGET.catalogShipped)
  })

  it('is the same bytes on another day and in a fresh process', async () => {
    const root = bundle()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-01T08:00:00Z'))
    const first = await snapshot(root)
    vi.setSystemTime(new Date('2027-07-15T23:30:00Z'))
    const second = await snapshot(root)
    expect(second).toEqual(first)
  })

  it('lists its tools in a fixed order, each name once', async () => {
    const modules = await load()
    const tools = JSON.parse(await toolsList(modules, { browser: true, computer: true })) as {
      tools: Array<{ name: string }>
    }
    const names = tools.tools.map((tool) => tool.name)
    expect(new Set(names).size).toBe(names.length)
    expect(names).toEqual(
      JSON.parse(await toolsList(await load(), { browser: true, computer: true })).tools.map(
        (tool: { name: string }) => tool.name,
      ),
    )
  })

  it('holds no clock time, date or random id in what it adds', async () => {
    const added = await snapshot(bundle())
    const texts = [
      added.replyStyle,
      added.visualFormat,
      added.subagent,
      added.toolsAgent,
      added.toolsBrowser,
      added.toolsComputer,
    ].join('\n')
    expect(texts).not.toMatch(/\b20\d\d-\d\d-\d\d\b/)
    expect(texts).not.toMatch(/\b\d\d:\d\d(:\d\d)?\b/)
    expect(texts).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i)
  })
  it('marks only what a first step needs to load upfront, and says the browser frame once', async () => {
    const modules = await load()
    const { tools } = JSON.parse(await toolsList(modules, { browser: true, computer: true })) as {
      tools: Array<{ name: string; description: string; _meta?: Record<string, unknown> }>
    }
    const upfront = tools.filter((tool) => tool._meta?.['anthropic/alwaysLoad'] === true)
    expect(upfront.map((tool) => tool.name)).toEqual([
      'browser_open',
      'browser_snapshot',
      'browser_read_text',
    ])
    expect(JSON.stringify(upfront).length).toBeLessThanOrEqual(BUDGET.toolsAlwaysLoaded)
    // Every tool a client may defer is still listed whole for a client that does not.
    expect(tools.length).toBeGreaterThan(upfront.length + 8)
    const frame = 'in a browser session of its own'
    expect(
      tools.filter((tool) => tool.description.includes(frame)).map((tool) => tool.name),
    ).toEqual(['browser_open'])
  })
})
