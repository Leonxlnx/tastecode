import type {
  ApprovalMode,
  Capabilities,
  Item,
  McpServer,
  Model,
  PlanStep,
  ProviderCommand,
  ProviderId,
  ProviderLimit,
  ProviderStatus,
  Skill,
  Usage,
} from '@harness/contracts'
import { PRODUCT_NAME } from '@harness/contracts/product'
import { demoDrawing, demoPhrases } from './demo-drawing'

/**
 * The made-up world the design sandbox shows: three signed-in providers,
 * a few projects and chats with finished transcripts. Nothing here is read
 * from or sent to a real provider; every name, number and file is invented.
 */

export type DemoPlatform = 'win32' | 'darwin' | 'linux'

export function detectDemoPlatform(): DemoPlatform {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent
  if (/Mac OS X|Macintosh/.test(agent)) return 'darwin'
  if (/Linux|X11/.test(agent) && !/Windows/.test(agent)) return 'linux'
  return 'win32'
}

export function demoHome(platform: DemoPlatform): string {
  if (platform === 'win32') return 'C:\\Users\\demo'
  return platform === 'darwin' ? '/Users/demo' : '/home/demo'
}

export function demoJoin(platform: DemoPlatform, ...parts: string[]): string {
  return parts.join(platform === 'win32' ? '\\' : '/')
}

/** One provider as the sandbox presents it: signed in, with models and limits. */
export type DemoProvider = {
  status: ProviderStatus
  models: Model[]
  email: string
  plan: string
  limits: (now: number) => ProviderLimit[]
  commands: ProviderCommand[]
  skills: (home: string, platform: DemoPlatform) => Skill[]
  mcp: McpServer[]
  /** The tool its dummy answers call, named the way the provider names it. */
  tool: string
}

const FULL_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

function model(
  id: string,
  displayName: string,
  description: string,
  reasoningEfforts: string[],
  extra: Partial<Model> = {},
): Model {
  return {
    id,
    displayName,
    description,
    isDefault: false,
    reasoningEfforts,
    serviceTiers: [],
    ...(reasoningEfforts.length > 0 ? { defaultReasoningEffort: 'high' } : {}),
    ...extra,
  }
}

/** Claude Code's own mode beside the effort, as its adapter declares it. */
const ULTRACODE = {
  serviceTiers: [
    {
      id: 'ultracode',
      name: 'Ultracode',
      description: 'Dynamic workflows on every task, at any effort',
    },
  ],
}

const DIRECT_SOURCE = { agent: 'optional', connection: false, direct: true } as const

const CLAUDE_CAPABILITIES: Capabilities = {
  // Its own limit-reset dialog, as the adapter declares it; the sandbox answers with a stand-in.
  limitResetCommand: { args: ['/limit-reset'] },
  steer: true,
  fork: false,
  interrupt: true,
  reasoningItems: true,
  approvals: true,
  userInput: true,
  autoReview: true,
  images: true,
  subagents: 'progress',
  multipleAccounts: true,
  context: {
    windows: [200_000, 1_000_000],
    compaction: true,
    compactionOff: true,
    defaultCompactAt: 93,
    latestCompactAt: 93,
  },
}

const CODEX_CAPABILITIES: Capabilities = {
  steer: true,
  fork: true,
  interrupt: true,
  reasoningItems: true,
  approvals: true,
  userInput: true,
  autoReview: true,
  images: true,
  subagents: 'progress',
  multipleAccounts: true,
  context: {
    windows: [272_000, 872_000],
    compaction: true,
    compactionOff: false,
    defaultCompactAt: 90,
    latestCompactAt: 90,
  },
}

const GROK_CAPABILITIES: Capabilities = {
  steer: false,
  fork: false,
  interrupt: true,
  reasoningItems: true,
  approvals: false,
  images: true,
  subagents: 'progress',
  context: { windows: [256_000], compaction: true, compactionOff: false, defaultCompactAt: 80 },
}

const HOUR = 60 * 60_000
const DAY = 24 * HOUR

function noTools(): Pick<McpServer, 'resources' | 'resourceTemplates'> {
  return { resources: [], resourceTemplates: [] }
}

function folderSkill(
  home: string,
  platform: DemoPlatform,
  folder: string,
  name: string,
  description: string,
  enabled = true,
): Skill {
  return {
    id: `skill:${folder}:${name}`,
    name,
    description,
    source: { type: 'folder', path: demoJoin(platform, home, folder, 'skills', name) },
    scope: 'user',
    enabled,
    dependencyErrors: [],
  }
}

export const DEMO_PROVIDERS: ReadonlyArray<DemoProvider> = [
  {
    status: {
      id: 'claude-code',
      displayName: 'Claude Code',
      installed: true,
      version: '2.4.0 (sandbox)',
      auth: 'authenticated',
      capabilities: CLAUDE_CAPABILITIES,
      setup: { installUrl: 'https://example.com/claude-code', login: 'provider' },
      source: DIRECT_SOURCE,
    },
    models: [
      model(
        'claude-fable-5-1',
        'Fable 5.1',
        'Fable 5.1 · Most capable for your hardest and longest-running tasks · Requires usage credits',
        FULL_EFFORTS,
        { ...ULTRACODE, price: { input: 10, output: 50 } },
      ),
      model(
        'claude-opus-5-5',
        'Opus 5.5',
        'Opus 5.5 with 1M context · Best for everyday, complex tasks',
        FULL_EFFORTS,
        { ...ULTRACODE, isDefault: true, price: { input: 4, output: 20 } },
      ),
      model(
        'claude-sonnet-5-5',
        'Sonnet 5.5',
        'Sonnet 5.5 · Efficient for routine tasks',
        FULL_EFFORTS,
        { ...ULTRACODE, price: { input: 2, output: 10 } },
      ),
      model(
        'claude-haiku-5-5',
        'Haiku 5.5',
        'Haiku 5.5 · Fastest for quick answers',
        ['low', 'medium', 'high'],
        { price: { input: 0.1, output: 0.5 } },
      ),
    ],
    email: 'designer@example.com',
    plan: 'max',
    limits: (now) => [
      {
        id: 'five_hour',
        label: 'Current session',
        usedPercent: 38,
        resetsAt: now + 2 * HOUR + 14 * 60_000,
        windowMinutes: 300,
      },
      {
        id: 'seven_day',
        label: 'Weekly limit',
        usedPercent: 61,
        resetsAt: now + 3 * DAY + 5 * HOUR,
        windowMinutes: 7 * 24 * 60,
      },
    ],
    commands: [
      {
        name: 'compact',
        description: 'Summarize the conversation to free context',
        kind: 'command',
        source: 'builtin',
      },
      { name: 'context', description: 'Show what fills the context window', source: 'builtin' },
      {
        name: 'review',
        description: 'Review the changes on this branch',
        kind: 'skill',
        source: 'builtin',
      },
      {
        name: 'design-taste',
        description: 'Art direction and a look-and-fix loop for UI work',
        kind: 'skill',
        source: 'plugin',
      },
      {
        name: 'release-notes',
        description: 'Draft release notes from merged pull requests',
        argumentHint: '<version>',
        kind: 'command',
        source: 'custom',
      },
    ],
    skills: (home, platform) => [
      folderSkill(
        home,
        platform,
        '.claude',
        'design-taste',
        'Art direction and a look-and-fix loop for UI work',
      ),
      folderSkill(
        home,
        platform,
        '.claude',
        'release-notes',
        'Draft release notes from merged pull requests',
      ),
      folderSkill(home, platform, '.claude', 'pdf', 'Read, fill and merge PDF files', false),
    ],
    mcp: [
      {
        id: 'github',
        displayName: 'GitHub',
        scope: 'global',
        enabled: true,
        auth: { status: 'authenticated', method: 'oauth' },
        startup: { state: 'ready' },
        tools: [
          {
            name: 'search_issues',
            description: 'Search issues and pull requests',
            inputSchema: { type: 'object' },
          },
          {
            name: 'get_pull_request',
            description: 'Read one pull request',
            inputSchema: { type: 'object' },
          },
        ],
        ...noTools(),
      },
      {
        id: 'figma',
        displayName: 'Figma',
        scope: 'project',
        enabled: true,
        auth: { status: 'sign_in_required', method: 'oauth' },
        startup: { state: 'stopped' },
        tools: [],
        ...noTools(),
      },
    ],
    tool: 'Grep',
  },
  {
    status: {
      id: 'codex',
      displayName: 'Codex',
      installed: true,
      version: '0.130.0 (sandbox)',
      auth: 'authenticated',
      capabilities: CODEX_CAPABILITIES,
      setup: { installUrl: 'https://example.com/codex', login: 'provider' },
      source: DIRECT_SOURCE,
    },
    models: [
      model('gpt-5.6-sol', 'GPT-5.6 Sol', 'Frontier agentic coding', FULL_EFFORTS.slice(0, 4), {
        isDefault: true,
        defaultReasoningEffort: 'medium',
        serviceTiers: [
          { id: 'priority', name: 'Fast', description: 'Faster answers at a higher rate' },
        ],
      }),
      model('gpt-5.6-terra', 'GPT-5.6 Terra', 'Everyday coding', FULL_EFFORTS.slice(0, 4), {
        defaultReasoningEffort: 'medium',
      }),
      model('gpt-5.5', 'GPT-5.5', 'Previous generation', ['low', 'medium', 'high'], {
        defaultReasoningEffort: 'medium',
      }),
    ],
    email: 'designer@example.com',
    plan: 'pro',
    limits: (now) => [
      {
        id: 'codex:primary',
        label: '5-hour limit',
        usedPercent: 12,
        resetsAt: now + 4 * HOUR + 2 * 60_000,
        windowMinutes: 300,
      },
      {
        id: 'codex:secondary',
        label: 'Weekly limit',
        usedPercent: 44,
        resetsAt: now + 5 * DAY,
        windowMinutes: 7 * 24 * 60,
      },
    ],
    commands: [
      {
        name: 'review',
        description: 'Review the working tree',
        kind: 'command',
        source: 'builtin',
      },
      { name: 'diff', description: 'Show the changes in this session', source: 'builtin' },
      {
        name: 'web-design',
        description: 'Build pages from reviewed references',
        kind: 'skill',
        source: 'custom',
      },
    ],
    skills: (home, platform) => [
      folderSkill(home, platform, '.codex', 'web-design', 'Build pages from reviewed references'),
    ],
    mcp: [],
    tool: 'shell',
  },
  {
    status: {
      id: 'grok',
      displayName: 'Grok',
      installed: true,
      version: '1.8.2 (sandbox)',
      auth: 'authenticated',
      capabilities: GROK_CAPABILITIES,
      setup: { installUrl: 'https://example.com/grok', login: 'provider' },
      source: DIRECT_SOURCE,
    },
    models: [
      model('grok-4.7', 'Grok 4.7', 'Reasoning and code', [], { isDefault: true }),
      model('grok-4.6', 'Grok 4.6', 'Previous generation', []),
    ],
    email: 'designer@example.com',
    plan: 'SuperGrok',
    limits: (now) => [
      {
        id: 'grok:weekly',
        label: 'Weekly limit',
        usedPercent: 22,
        resetsAt: now + 6 * DAY,
        windowMinutes: 7 * 24 * 60,
      },
    ],
    commands: [],
    skills: () => [],
    mcp: [],
    tool: 'search_files',
  },
]

export function demoProvider(id: ProviderId): DemoProvider | undefined {
  return DEMO_PROVIDERS.find((entry) => entry.status.id === id)
}

/** An item as a transcript script writes it; the server adds identity and time. */
export type DemoItem = Omit<Item, 'id' | 'turnId' | 'status' | 'createdAt'> & {
  status?: Item['status']
}

export type DemoUsage = Omit<Usage, 'cumulative' | 'inputIncludesCached'>

export type DemoTurn = {
  prompt: string
  /** How long before "now" the turn started. */
  agoMs: number
  durationMs: number
  items: DemoItem[]
  plan?: PlanStep[]
  diff?: string
  usage?: DemoUsage
  /** A turn that ended on this error. */
  error?: string
  /** Files that went with the prompt. */
  attachments?: string[]
}

export type DemoChat = {
  id: string
  title: string
  provider: ProviderId
  model: string
  effort?: string
  approval: ApprovalMode
  pinned?: boolean
  unread?: boolean
  turns: DemoTurn[]
}

export type DemoFile = { path: string; content: string }

export type DemoProject = {
  name: string
  branch: string
  branches: string[]
  pinned: boolean
  createdAgoMs: number
  files: DemoFile[]
  chats: DemoChat[]
}

function toolCall(name: string, args: Record<string, unknown>, output: string): DemoItem {
  return { type: 'tool_call', text: `${name}\n${JSON.stringify(args)}\n${output}` }
}

function assistant(text: string): DemoItem {
  return { type: 'message', role: 'assistant', phase: 'final_answer', text }
}

const FOCUS_RING_DIFF = `diff --git a/apps/web/src/styles/focus-ring.css b/apps/web/src/styles/focus-ring.css
--- a/apps/web/src/styles/focus-ring.css
+++ b/apps/web/src/styles/focus-ring.css
@@ -12,4 +12,5 @@
 .composer:focus-within {
-  outline: 2px solid var(--accent);
-  outline-offset: 2px;
+  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);
+  outline-offset: 1px;
+  box-shadow: inset 0 0 0 1px var(--line-strong);
 }
`

const SIDEBAR_SPACING_DIFF = `diff --git a/apps/web/src/styles/app.css b/apps/web/src/styles/app.css
--- a/apps/web/src/styles/app.css
+++ b/apps/web/src/styles/app.css
@@ -402,7 +402,7 @@
 .sessrow {
-  padding: 5px 10px;
+  padding: 4px 8px;
   gap: 8px;
 }
@@ -517,6 +517,6 @@
 .rail__section-title {
-  margin-block: 14px 6px;
+  margin-block: 16px 8px;
 }
@@ -688,5 +688,5 @@
 .rail__footer {
-  padding-inline: 10px;
+  padding-inline: 12px;
 }
`

function usage(totalTokens: number, contextWindow: number, modelId: string): DemoUsage {
  return {
    inputTokens: Math.round(totalTokens * 0.82),
    cachedInputTokens: Math.round(totalTokens * 0.6),
    outputTokens: Math.round(totalTokens * 0.14),
    reasoningTokens: Math.round(totalTokens * 0.04),
    totalTokens,
    contextWindow,
    model: modelId,
  }
}

const SPECIMEN_LONG_PROMPT = `We need offline drafts in the editor before the beta. Here is what I wrote up with Mara this morning, please read it all before you start:

Goal
- A draft survives a closed laptop, a lost connection and a crash.
- Nothing the person typed is ever lost, even mid-sentence.
- When the connection comes back, the draft syncs without asking.

What we know
1. Drafts live only in memory today, in the editor's store.
2. The save call fires on blur and every 30 seconds.
3. Two tabs on the same document overwrite each other silently.
4. The server already keeps a version number per document.

Constraints
- No new dependency for storage; IndexedDB through the small wrapper we have is fine.
- The editor must stay at 60 fps while typing, so nothing heavy on each keystroke.
- Conflicts are shown, never merged silently: the person picks.

Open questions for you
- Should a draft be kept per tab or per document?
- What do we show when the server version is newer than the draft?
- Can we reuse the version number for conflict checks, or do we need a hash?

Please start with a short plan, then the storage layer with tests, then the sync. Keep the editor's look exactly as it is.`

const SPECIMEN_ANSWER = `I read the editor store, the save path and the server's document routes. Drafts can be made durable with a small layer under the store; the sync then only has to compare versions.

## The plan

Drafts are kept per document, not per tab, so two tabs see the same draft and the overwrite goes away.

- **Write-behind:** each change is queued and written to IndexedDB at most every 400 ms, off the typing path.
- **Recovery:** on open, a draft newer than the server's copy is offered back with one click.
- **Conflicts:** when the server's version moved on, both versions are shown side by side and the person picks.

### What it costs

| Moment | Work | Budget |
| --- | --- | --- |
| A key press | queue one change | under 0.1 ms |
| Every 400 ms | one IndexedDB write | 2 to 4 ms, off the frame |
| Opening a document | one read | under 10 ms |
| Back online | one version check | one request |

### The storage layer

The draft store is a thin wrapper over the existing one:

\`\`\`ts
export async function saveDraft(doc: string, text: string, version: number) {
  await db.put('drafts', { doc, text, version, at: Date.now() })
}
\`\`\`

The editor queues instead of saving on each change:

\`\`\`tsx
export function useDraft(doc: string) {
  const queue = useRef<string | null>(null)
  useEffect(() => {
    const timer = setInterval(() => flush(doc, queue), 400)
    return () => clearInterval(timer)
  }, [doc])
}
\`\`\`

The tests for it run on their own:

\`\`\`bash
pnpm vitest run drafts
\`\`\`

1. Open a document, type, and close the tab mid-sentence.
2. Open it again: the draft comes back, as in [the recovery notes](https://example.com/recovery) and \`drafts.ts\`.
3. Change it on a second machine and come back online: both versions are offered.

> The server's version number is enough for the conflict check; a hash would only add work.

I will start with the storage layer and its tests.`

export const DEMO_PROJECTS: ReadonlyArray<DemoProject> = [
  {
    name: 'tastecode',
    branch: 'feat/prompt-bar-polish',
    branches: ['main', 'dev', 'feat/prompt-bar-polish', 'fix/sidebar-spacing'],
    pinned: true,
    createdAgoMs: 40 * DAY,
    files: [
      {
        path: 'README.md',
        content: `# ${PRODUCT_NAME}\n\nA desktop app for coding agents. (Sandbox copy.)\n`,
      },
      {
        path: 'package.json',
        content: '{\n  "name": "tastecode",\n  "private": true\n}\n',
      },
      {
        path: 'apps/web/src/styles/focus-ring.css',
        content:
          '.composer:focus-within {\n  outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent);\n  outline-offset: 1px;\n}\n',
      },
      { path: 'apps/web/src/styles/app.css', content: '/* Sandbox copy of the app styles. */\n' },
      { path: 'apps/web/src/ui/Composer.tsx', content: 'export function Composer() {}\n' },
      { path: 'apps/web/src/ui/Sidebar.tsx', content: 'export function Sidebar() {}\n' },
      { path: 'apps/web/src/ui/Thread.tsx', content: 'export function Thread() {}\n' },
    ],
    chats: [
      {
        id: 'demo-specimen',
        title: 'Offline drafts in the editor',
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        effort: 'high',
        approval: 'auto',
        turns: [
          {
            prompt: 'How does the editor save today, and when?',
            agoMs: 50 * 60_000,
            durationMs: 14_000,
            items: [
              assistant(
                'On blur and every 30 seconds, from memory only: a crash between two saves loses what was typed since the last one.',
              ),
            ],
          },
          {
            prompt: SPECIMEN_LONG_PROMPT,
            agoMs: 40 * 60_000,
            durationMs: 96_000,
            items: [
              toolCall(
                'Read',
                { file_path: 'apps/web/src/ui/Thread.tsx' },
                'export function Thread() {}',
              ),
              toolCall(
                'Grep',
                { pattern: 'max-width', path: 'apps/web/src/styles' },
                'app.css:212\napp.css:388',
              ),
              toolCall(
                'Bash',
                { command: 'pnpm vitest run thread' },
                ' ✓ thread.test.ts (12 tests) 412ms',
              ),
              assistant(SPECIMEN_ANSWER),
            ],
            usage: usage(52_100, 200_000, 'claude-opus-5-5'),
          },
          {
            prompt: 'Run the end-to-end tests for drafts and push the branch.',
            attachments: ['/home/demo/Desktop/conflict-dialog.png', '/home/demo/notes/e2e-plan.md'],
            agoMs: 20 * 60_000,
            durationMs: 21_000,
            items: [
              toolCall(
                'Bash',
                { command: 'pnpm test:e2e drafts' },
                'Error: browser exited before the first page',
              ),
            ],
            error: 'The test browser could not start, so the run stopped.',
          },
        ],
      },
      {
        id: 'demo-focus-ring',
        title: 'Soften the prompt bar focus ring',
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        effort: 'high',
        approval: 'auto',
        turns: [
          {
            prompt:
              'The focus ring on the prompt bar feels too loud in dark mode. Can you soften it without losing contrast for keyboard users?',
            agoMs: 2 * HOUR,
            durationMs: 48_000,
            items: [
              {
                type: 'reasoning',
                text: 'The ring comes from `.composer:focus-within` in focus-ring.css: a 2px outline in the full accent colour. Keyboard users still need a visible ring, so I will lower its strength and add an inner hairline instead of removing it.',
              },
              toolCall(
                'Grep',
                { pattern: 'focus-within', path: 'apps/web/src/styles' },
                'apps/web/src/styles/app.css:812\napps/web/src/styles/focus-ring.css:12',
              ),
              toolCall(
                'Read',
                { file_path: 'apps/web/src/styles/focus-ring.css' },
                '.composer:focus-within {\n  outline: 2px solid var(--accent);\n  outline-offset: 2px;\n}',
              ),
              {
                type: 'file_change',
                path: 'apps/web/src/styles/focus-ring.css',
                linesAdded: 3,
                linesRemoved: 2,
                text: FOCUS_RING_DIFF,
              },
              {
                type: 'command',
                command: 'pnpm exec vitest run src/styles/focus-outline.test.ts',
                exitCode: 0,
                durationMs: 3_400,
                text: ' ✓ src/styles/focus-outline.test.ts (6 tests) 41ms\n\n Test Files  1 passed (1)\n      Tests  6 passed (6)',
              },
              assistant(
                'I softened the ring rather than removing it:\n\n- The outline now mixes the accent at **55%** instead of drawing it at full strength.\n- It sits 1px from the bar instead of 2px, so it reads as part of the control.\n- An inner hairline in `--line-strong` keeps the edge visible on dark surfaces.\n\nThe focus-outline tests still pass. Keyboard focus measures 3.4:1 against `--bg-prompt`, above the 3:1 that WCAG asks for non-text contrast.',
              ),
            ],
            diff: FOCUS_RING_DIFF,
            usage: usage(41_200, 200_000, 'claude-opus-5-5'),
          },
          {
            prompt: 'Looks better. Does the light theme still pass?',
            agoMs: 110 * 60_000,
            durationMs: 22_000,
            items: [
              {
                type: 'command',
                command: 'pnpm exec vitest run src/styles/muted-text-contrast.test.ts',
                exitCode: 0,
                durationMs: 2_900,
                text: ' ✓ src/styles/muted-text-contrast.test.ts (4 tests) 18ms\n\n Test Files  1 passed (1)\n      Tests  4 passed (4)',
              },
              assistant(
                'Yes. In the light theme the mixed accent lands at **4.1:1** against the prompt bar, and the contrast tests pass.\n\nIf you want it quieter still, `50%` is the lowest mix that keeps 3:1 in both themes.',
              ),
            ],
            usage: usage(44_900, 200_000, 'claude-opus-5-5'),
          },
          {
            prompt: 'Keep 55%. Anything else to check before I merge?',
            agoMs: 100 * 60_000,
            durationMs: 8_000,
            items: [
              assistant(
                'Ready to merge. The ring, the inner hairline and both themes are covered by the focus-outline and contrast tests, and both pass.',
              ),
            ],
            usage: usage(46_100, 200_000, 'claude-opus-5-5'),
          },
        ],
      },
      {
        id: 'demo-sidebar-audit',
        title: 'Audit sidebar spacing',
        provider: 'codex',
        model: 'gpt-5.6-sol',
        effort: 'medium',
        approval: 'auto',
        turns: [
          {
            prompt: 'Audit the sidebar spacing against the 4px grid and list anything off.',
            agoMs: 26 * HOUR,
            durationMs: 96_000,
            plan: [
              { text: 'Measure every spacing value in the sidebar styles', status: 'done' },
              { text: 'Compare them against the 4px grid', status: 'done' },
              { text: 'Report the values that are off', status: 'done' },
            ],
            items: [
              {
                type: 'tool_call',
                text: `spawn_agent\n${JSON.stringify({
                  prompt:
                    'List every padding, margin and gap in the sidebar styles and flag the values that are not multiples of 4px.',
                  agent_type: 'explorer',
                })}`,
                subagent: {
                  id: 'demo-explorer-1',
                  name: 'Explorer',
                  description: 'Measure sidebar spacing',
                  state: 'completed',
                  toolUses: 14,
                  tokens: 23_800,
                  durationMs: 41_000,
                  summary:
                    'Found 31 spacing values in the sidebar rules. Three are off the grid: .sessrow padding (5px 10px), .rail__section-title margin (14px 6px) and .rail__footer padding-inline (10px).',
                },
              },
              assistant(
                'The sidebar is almost entirely on the 4px grid. Three values are off:\n\n| Rule | Now | On the grid |\n| --- | --- | --- |\n| `.sessrow` padding | 5px 10px | 4px 8px |\n| `.rail__section-title` margin | 14px 6px | 16px 8px |\n| `.rail__footer` padding-inline | 10px | 12px |\n\nEverything else, 28 values, already uses multiples of 4.',
              ),
            ],
            usage: usage(63_000, 272_000, 'gpt-5.6-sol'),
          },
          {
            prompt: 'Fix the three off-grid values.',
            agoMs: 25 * HOUR,
            durationMs: 31_000,
            items: [
              toolCall(
                'shell',
                { command: ['rg', '-n', 'sessrow|rail__section-title|rail__footer', 'app.css'] },
                '402:.sessrow {\n517:.rail__section-title {\n688:.rail__footer {',
              ),
              {
                type: 'file_change',
                path: 'apps/web/src/styles/app.css',
                linesAdded: 3,
                linesRemoved: 3,
                text: SIDEBAR_SPACING_DIFF,
              },
              assistant(
                'Done. The three rules now use `4px 8px`, `16px 8px` and `12px`. Rows got 2px shorter, so the list fits one more chat at the default window height.',
              ),
            ],
            diff: SIDEBAR_SPACING_DIFF,
            usage: usage(214_000, 272_000, 'gpt-5.6-sol'),
          },
        ],
      },
      {
        id: 'demo-transcript-jump',
        title: 'Why does the transcript jump on resize?',
        provider: 'grok',
        model: 'grok-4.7',
        approval: 'full',
        turns: [
          {
            prompt:
              'When I resize the window the transcript jumps up a few lines. What causes that?',
            agoMs: 3 * DAY,
            durationMs: 19_000,
            items: [
              {
                type: 'reasoning',
                text: 'Resizing changes line wrapping, so every row above the viewport changes height. Without an anchor the scroll offset stays fixed in pixels while the content above it grows.',
              },
              assistant(
                'Rows above the viewport rewrap when the width changes, so they grow or shrink while the scroll offset stays the same number of pixels. The content under your eyes moves.\n\nAnchor the scroll to the first visible row instead:\n\n```ts\nconst anchor = firstVisibleRow(list)\nconst before = anchor.getBoundingClientRect().top\nobserver.observe(list)\n// after layout\nlist.scrollTop += anchor.getBoundingClientRect().top - before\n```\n\nThe browser can do this for you with `overflow-anchor: auto`, but it ignores virtualised rows that are not in the DOM, so the manual anchor is the reliable fix here.',
              ),
            ],
            usage: usage(18_300, 256_000, 'grok-4.7'),
          },
        ],
      },
      {
        id: 'demo-release-notes',
        title: 'Release notes for v0.5.0',
        provider: 'claude-code',
        model: 'claude-sonnet-5-5',
        effort: 'medium',
        approval: 'ask',
        pinned: true,
        turns: [
          {
            prompt: 'Draft short release notes for v0.5.0 from the merged pull requests.',
            agoMs: 5 * HOUR,
            durationMs: 37_000,
            items: [
              toolCall(
                'mcp__github__search_issues',
                { query: 'is:pr is:merged milestone:v0.5.0' },
                '24 pull requests',
              ),
              assistant(
                `## ${PRODUCT_NAME} 0.5.0\n\n**New**\n- Sub-agents show live progress in the transcript.\n- A design sandbox for trying the UI in a browser with dummy data.\n\n**Better**\n- Settings open faster with many providers.\n- The prompt bar focus ring is softer in dark mode.\n\n**Fixed**\n- Large chats reconnect without reloading the whole history.\n- The sidebar keeps its scroll position after a chat finishes.`,
              ),
            ],
            usage: usage(29_800, 200_000, 'claude-sonnet-5-5'),
          },
        ],
      },
    ],
  },
  {
    name: 'design-system',
    branch: 'main',
    branches: ['main', 'tokens/dark-mode'],
    pinned: false,
    createdAgoMs: 18 * DAY,
    files: [
      { path: 'README.md', content: '# design-system\n\nTokens and components. (Sandbox copy.)\n' },
      { path: 'tokens/color.json', content: '{\n  "surface": "#1a1a1a"\n}\n' },
      { path: 'tokens/radius.json', content: '{\n  "md": "8px"\n}\n' },
    ],
    chats: [
      {
        id: 'demo-token-audit',
        title: 'Dark mode token audit',
        provider: 'codex',
        model: 'gpt-5.6-terra',
        effort: 'medium',
        approval: 'auto',
        turns: [
          {
            prompt: 'Which surface tokens are too close to each other in dark mode?',
            agoMs: 2 * DAY,
            durationMs: 28_000,
            items: [
              toolCall(
                'shell',
                { command: ['cat', 'tokens/color.json'] },
                '{ "surface": "#1a1a1a", "surface-2": "#222222", "surface-3": "#2b2b2b" }',
              ),
              assistant(
                '`surface` and `surface-2` differ by only **1.1:1**, so a card on a panel barely separates. `surface-3` is fine at 1.3:1 against `surface`.\n\nRaising `surface-2` to `#252525` gives 1.2:1 without making menus look grey.',
              ),
            ],
            usage: usage(22_100, 272_000, 'gpt-5.6-terra'),
          },
        ],
      },
      {
        id: 'demo-radius-scale',
        title: 'Radius scale proposal',
        provider: 'claude-code',
        model: 'claude-opus-5-5',
        effort: 'high',
        approval: 'auto',
        turns: [
          {
            prompt: 'Propose a radius scale that works with 32px controls.',
            agoMs: 6 * DAY,
            durationMs: 24_000,
            items: [
              assistant(
                'A scale tuned to 32px controls:\n\n| Token | Value | Used for |\n| --- | --- | --- |\n| `--r-sm` | 5px | chips, tags |\n| `--r-md` | 8px | buttons, inputs |\n| `--r-lg` | 12px | menus, popovers |\n| `--r-card` | 16px | cards, panels |\n| `--r-2xl` | 20px | the prompt bar |\n\nKeep nested corners concentric: an inner radius is the outer one minus the padding between them.',
              ),
            ],
            usage: usage(12_400, 200_000, 'claude-opus-5-5'),
          },
        ],
      },
    ],
  },
  {
    name: 'website',
    branch: 'main',
    branches: ['main'],
    pinned: false,
    createdAgoMs: 9 * DAY,
    files: [
      { path: 'index.html', content: '<!doctype html>\n<title>Website</title>\n' },
      { path: 'styles.css', content: 'body { margin: 0; }\n' },
    ],
    chats: [
      {
        id: 'demo-hero-copy',
        title: 'Hero copy variations',
        provider: 'grok',
        model: 'grok-4.7',
        approval: 'auto',
        unread: true,
        turns: [
          {
            prompt: 'Give me three hero headlines for the landing page. Short, no buzzwords.',
            agoMs: 40 * 60_000,
            durationMs: 11_000,
            items: [
              assistant(
                '1. **Your agents, one window.**\n2. **Code with every model you pay for.**\n3. **Ask once. Watch it work.**\n\nThe first is the clearest for someone who has never heard of the app.',
              ),
            ],
            usage: usage(6_200, 256_000, 'grok-4.7'),
          },
        ],
      },
    ],
  },
]

/**
 * The dummy answer a live turn streams. It names what the sandbox is so a
 * screenshot of it can never be mistaken for a real reply.
 */
export function demoReply(prompt: string, providerName: string) {
  const quoted = prompt.trim().replace(/\s+/g, ' ')
  const shown = quoted.length > 90 ? `${quoted.slice(0, 89)}…` : quoted
  const keyword =
    quoted
      .split(/[^A-Za-z0-9_-]+/)
      .filter((word) => word.length > 3)
      .sort((a, b) => b.length - a.length)[0] ?? 'prompt'
  return {
    thinking: `The user wrote "${shown}". This is the design sandbox, so I will look around briefly and answer with placeholder text that streams like a real reply.`,
    toolArgs: { pattern: keyword, path: 'apps/web/src' },
    toolOutput: 'apps/web/src/ui/Composer.tsx:118\napps/web/src/ui/Thread.tsx:2294',
    // "specimen" in the prompt: the reading specimen's answer three times, a long answer
    // with headings, a table and code blocks to measure a stream by.
    answer: /specimen/i.test(quoted)
      ? [SPECIMEN_ANSWER, SPECIMEN_ANSWER, SPECIMEN_ANSWER].join('\n\n')
      : /```svg/.test(prompt)
        ? demoDrawing(prompt)
        : /^Think of .*phrase/.test(prompt)
          ? demoPhrases(prompt)
          : `This is a dummy answer from the design sandbox, streamed as ${providerName} would stream it. No provider ran and nothing left this browser tab.\n\nYou asked: “${shown}”\n\n- The prompt bar, sidebar and transcript are the real components.\n- This text arrives word by word through \`item.delta\` events, as in a real turn.\n- **Stop** ends the turn; a prompt sent meanwhile waits in the queue or steers it.\n\n\`\`\`ts\nconst sandbox = { provider: '${providerName}', streaming: true }\n\`\`\`\n\nEdit a stylesheet and Vite reloads it in place, so you can restyle this answer while it streams.`,
  }
}
