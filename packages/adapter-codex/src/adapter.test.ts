import { describe, expect, it } from 'vitest'
import { UserInputRequestSchema } from '@harness/contracts'
import type { AccountUpdatedNotification } from './generated/v2/AccountUpdatedNotification'
import type { ConfigWarningNotification } from './generated/v2/ConfigWarningNotification'
import type { GuardianApprovalReviewAction } from './generated/v2/GuardianApprovalReviewAction'
import type { ItemGuardianApprovalReviewCompletedNotification } from './generated/v2/ItemGuardianApprovalReviewCompletedNotification'
import type { ItemGuardianApprovalReviewStartedNotification } from './generated/v2/ItemGuardianApprovalReviewStartedNotification'
import type { RemoteControlStatusChangedNotification } from './generated/v2/RemoteControlStatusChangedNotification'
import type { ThreadStatusChangedNotification } from './generated/v2/ThreadStatusChangedNotification'
import type { ThreadTokenUsageUpdatedNotification } from './generated/v2/ThreadTokenUsageUpdatedNotification'
import type { WarningNotification } from './generated/v2/WarningNotification'
import type { ErrorNotification } from './generated/v2/ErrorNotification'
import {
  CODEX_APPROVAL,
  CODEX_CAPABILITIES,
  CodexAdapter,
  formatCodexWarning,
  mapCodexContextUsage,
  mapCodexError,
  mapCodexUsage,
  isIgnorableCodexNotification,
  mapApprovalResponse,
  mapApprovalRequest,
  mapAutoApprovalReview,
  mapUserInputRequest,
  permissionInterruptParams,
} from './adapter.js'

const capturedTokenUsage = {
  threadId: 'captured-thread',
  turnId: 'captured-turn',
  tokenUsage: {
    total: {
      inputTokens: 570_000,
      cachedInputTokens: 490_000,
      outputTokens: 25_000,
      reasoningOutputTokens: 6_152,
      totalTokens: 601_152,
    },
    last: {
      inputTokens: 97_000,
      cachedInputTokens: 80_000,
      outputTokens: 4_000,
      reasoningOutputTokens: 1_000,
      totalTokens: 102_000,
    },
    modelContextWindow: 258_400,
  },
} satisfies ThreadTokenUsageUpdatedNotification

/** Sanitized frames captured from Codex 0.146.0 on Windows. */
const capturedStarted = {
  threadId: 'captured-thread',
  turnId: 'captured-turn',
  startedAtMs: 1_785_627_335_059,
  reviewId: 'captured-review',
  targetItemId: 'captured-item',
  review: {
    status: 'inProgress',
    riskLevel: null,
    userAuthorization: null,
    rationale: null,
  },
  action: {
    type: 'command',
    source: 'shell',
    command: 'pwsh -Command git status --short',
    cwd: 'D:\\repo',
  },
} satisfies ItemGuardianApprovalReviewStartedNotification

const capturedCompleted = {
  ...capturedStarted,
  completedAtMs: 1_785_627_339_124,
  decisionSource: 'agent',
  review: {
    status: 'approved',
    riskLevel: 'low',
    userAuthorization: 'high',
    rationale: 'The user explicitly authorized this read-only git status check.',
  },
} satisfies ItemGuardianApprovalReviewCompletedNotification

const capturedRemoteControlStatus = {
  status: 'disabled',
  serverName: 'captured-server',
  installationId: 'captured-installation',
  environmentId: null,
} satisfies RemoteControlStatusChangedNotification

const capturedThreadStatus = {
  threadId: 'captured-thread',
  status: { type: 'idle' },
} satisfies ThreadStatusChangedNotification

/** Sanitized startup frames captured from Codex 0.157.0 on macOS. */
const capturedConfigWarning = {
  summary:
    'Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\n  user (/Users/captured/.codex/config.toml): `features.retired_flag` is ignored.',
  details: null,
} satisfies ConfigWarningNotification

const capturedConfigWarningStderr =
  '\u001b[2m2026-09-26T08:26:12.741168Z\u001b[0m \u001b[31mERROR\u001b[0m \u001b[2mcodex_app_server\u001b[0m\u001b[2m:\u001b[0m Codex is ignoring 1 unrecognized configuration setting. Check for typos or deprecated settings.\n  user (/Users/captured/.codex/config.toml): `features.retired_flag` is ignored.\n'

const capturedAccountUpdated = {
  authMode: 'chatgpt',
  planType: 'pro',
} satisfies AccountUpdatedNotification

const capturedWarning = {
  threadId: 'captured-thread',
  message:
    'Under-development features enabled: default_mode_request_user_input. Under-development features are incomplete and may behave unpredictably.',
} satisfies WarningNotification

const capturedError = {
  threadId: 'captured-thread',
  turnId: 'captured-turn',
  willRetry: false,
  error: {
    message: 'Failed to parse server response',
    codexErrorInfo: 'internalServerError',
    additionalDetails: null,
  },
} satisfies ErrorNotification

describe('Codex notifications', () => {
  it('does not present cumulative thread usage as current context occupancy', () => {
    expect(mapCodexUsage(capturedTokenUsage, 'gpt-5.6')).toEqual({
      model: 'gpt-5.6',
      inputTokens: 570_000,
      cachedInputTokens: 490_000,
      outputTokens: 25_000,
      reasoningTokens: 6_152,
      totalTokens: 601_152,
      cumulative: true,
      inputIncludesCached: true,
    })
  })

  it('reports the last request as context occupancy beside the accounting', () => {
    expect(mapCodexContextUsage(capturedTokenUsage, 'gpt-5.6')).toEqual({
      model: 'gpt-5.6',
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalTokens: 102_000,
      contextWindow: 258_400,
    })
    const unknownWindow = {
      ...capturedTokenUsage,
      tokenUsage: { ...capturedTokenUsage.tokenUsage, modelContextWindow: null },
    }
    expect(mapCodexContextUsage(unknownWindow)).toBeUndefined()
  })

  it('does not collapse a failed account read into signed out', async () => {
    await expect(new CodexAdapter().account()).rejects.toThrow('adapter not started')
  })

  it('silences the captured startup-only remote-control status', () => {
    expect(capturedRemoteControlStatus.status).toBe('disabled')
    expect(isIgnorableCodexNotification('remoteControl/status/changed')).toBe(true)
    expect(isIgnorableCodexNotification('new/provider/event')).toBe(false)
  })

  it('silences the captured provider thread status', () => {
    expect(capturedThreadStatus.status).toEqual({ type: 'idle' })
    expect(isIgnorableCodexNotification('thread/status/changed')).toBe(true)
  })

  it('leaves config warnings to the stderr line Codex already writes', () => {
    expect(capturedConfigWarningStderr).toContain(capturedConfigWarning.summary)
    expect(isIgnorableCodexNotification('configWarning')).toBe(true)
  })

  it('silences the captured account update that account/read already answers', () => {
    expect(capturedAccountUpdated.authMode).toBe('chatgpt')
    expect(isIgnorableCodexNotification('account/updated')).toBe(true)
  })

  it('preserves the captured Codex warning text', () => {
    expect(formatCodexWarning(capturedWarning)).toBe(`Codex warning: ${capturedWarning.message}`)
  })

  it('surfaces a terminal turn error but leaves retries to Codex', () => {
    expect(mapCodexError(capturedError)).toEqual({
      type: 'thread.error',
      threadId: 'captured-thread',
      message: 'Failed to parse server response',
    })
    expect(mapCodexError({ ...capturedError, willRetry: true })).toBeUndefined()
  })

  it('explains a request the API refused as too large instead of showing its JSON', () => {
    const raw =
      '{"error":{"message":"Encoded request body exceeds 67108864 bytes","type":"invalid_request_error","code":"invalid_request_error"}}'
    expect(
      mapCodexError({ ...capturedError, error: { ...capturedError.error, message: raw } }),
    ).toEqual({
      type: 'thread.error',
      threadId: 'captured-thread',
      message:
        'This chat is too large for Codex to send: one request would pass its 64 MB limit, usually because of the images the chat holds. Continue in a new chat.',
    })
  })
})

describe('Codex auto-review', () => {
  it('advertises the capability and maps captured lifecycle frames', () => {
    expect(CODEX_CAPABILITIES.autoReview).toBe(true)
    expect(CODEX_APPROVAL['auto-review']).toEqual({
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      approvalsReviewer: 'auto_review',
    })
    expect(CODEX_APPROVAL.full).toEqual({
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      approvalsReviewer: 'user',
    })
    expect(mapAutoApprovalReview(capturedStarted)).toEqual({
      id: 'captured-review',
      turnId: 'captured-turn',
      status: 'in_progress',
      description: 'Run pwsh -Command git status --short',
      startedAt: 1_785_627_335_059,
    })
    expect(mapAutoApprovalReview(capturedCompleted)).toEqual({
      id: 'captured-review',
      turnId: 'captured-turn',
      status: 'approved',
      description: 'Run pwsh -Command git status --short',
      rationale: 'The user explicitly authorized this read-only git status check.',
      riskLevel: 'low',
      startedAt: 1_785_627_335_059,
      completedAt: 1_785_627_339_124,
    })
  })

  it.each([
    [
      { type: 'execve', source: 'unifiedExec', program: 'node', argv: ['script.js'], cwd: '/repo' },
      'Run node script.js',
    ],
    [{ type: 'applyPatch', cwd: '/repo', files: ['/repo/a.ts', '/repo/b.ts'] }, 'Edit 2 files'],
    [
      {
        type: 'networkAccess',
        target: 'https://example.com',
        host: 'example.com',
        protocol: 'https',
        port: 443,
      },
      'Connect to https://example.com',
    ],
    [
      {
        type: 'mcpToolCall',
        server: 'github',
        toolName: 'search',
        connectorId: null,
        connectorName: null,
        toolTitle: 'Search GitHub',
      },
      'Use Search GitHub',
    ],
    [
      {
        type: 'requestPermissions',
        reason: 'read another folder',
        permissions: { network: null, fileSystem: null },
      },
      'Request extra permissions: read another folder',
    ],
  ] satisfies Array<[GuardianApprovalReviewAction, string]>)(
    'describes %s neutrally',
    (action, description) => {
      expect(mapAutoApprovalReview({ ...capturedStarted, action })).toMatchObject({ description })
    },
  )
})

describe('Codex structured user input', () => {
  it('advertises support and maps the captured wire shape', () => {
    expect(CODEX_CAPABILITIES.userInput).toBe(true)
    expect(
      mapUserInputRequest({
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'questions-1',
        autoResolutionMs: null,
        questions: [
          {
            id: 'palette',
            header: 'Colour',
            question: 'Do you already have a palette?',
            isOther: true,
            isSecret: false,
            options: [{ label: 'Decide for me', description: 'Infer the strongest direction.' }],
          },
        ],
      }),
    ).toMatchObject({
      id: 'questions-1',
      turnId: 'turn-1',
      autoResolutionMs: null,
      questions: [
        {
          id: 'palette',
          header: 'Colour',
          question: 'Do you already have a palette?',
          allowOther: true,
          secret: false,
          options: [{ label: 'Decide for me', description: 'Infer the strongest direction.' }],
        },
      ],
    })
  })

  it('fits blank wire text and an out-of-range timeout to the shared contract', () => {
    const params = {
      threadId: 'thread-1',
      turnId: 'turn-1',
      itemId: 'questions-1',
      autoResolutionMs: 300_000,
      questions: [
        {
          id: 'palette',
          header: ' ',
          question: 'Do you already have a palette?',
          isOther: false,
          isSecret: false,
          options: [
            { label: 'Decide for me', description: '' },
            { label: '', description: 'An option nobody can name' },
          ],
        },
        {
          id: 'name',
          header: 'Name',
          question: '',
          isOther: true,
          isSecret: false,
          options: null,
        },
      ],
    }
    const request = mapUserInputRequest(params)
    expect(UserInputRequestSchema.safeParse(request).success).toBe(true)
    expect(request).toMatchObject({
      autoResolutionMs: null,
      questions: [
        {
          id: 'palette',
          header: 'Do you already have a palette?',
          question: 'Do you already have a palette?',
          options: [{ label: 'Decide for me', description: 'Decide for me' }],
        },
        { id: 'name', header: 'Name', question: 'Name', options: null },
      ],
    })
    expect(mapUserInputRequest({ ...params, autoResolutionMs: 30_000 }).autoResolutionMs).toBe(null)
    expect(mapUserInputRequest({ ...params, autoResolutionMs: 120_000 }).autoResolutionMs).toBe(
      120_000,
    )
  })
})

describe('Codex permission approval', () => {
  const requested = {
    network: { enabled: true },
    fileSystem: { read: ['D:\\reference'], write: null },
  }

  it('answers the permission-profile wire request with the requested grant and scope', () => {
    expect(mapApprovalResponse('permissions', 'approve', requested)).toEqual({
      permissions: requested,
      scope: 'turn',
    })
    expect(mapApprovalResponse('permissions', 'approve-session', requested)).toEqual({
      permissions: requested,
      scope: 'session',
    })
  })

  it('denies the permission-profile wire request with an empty turn grant', () => {
    expect(mapApprovalResponse('permissions', 'deny', requested)).toEqual({
      permissions: {},
      scope: 'turn',
    })
    expect(mapApprovalResponse('permissions', 'abort', requested)).toEqual({
      permissions: {},
      scope: 'turn',
    })
  })

  it('shows the exact requested access separately from the provider reason', () => {
    expect(
      mapApprovalRequest({
        kind: 'permissions',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'permission-1',
          environmentId: null,
          startedAtMs: 1,
          cwd: 'D:\\repo',
          reason: 'Read the supplied reference and fetch its font.',
          permissions: requested,
        },
      }),
    ).toMatchObject({
      id: 'permission-1',
      kind: 'permissions',
      cwd: 'D:\\repo',
      reason: 'Read the supplied reference and fetch its font.',
      command: `Requested access:\n${JSON.stringify(requested, null, 2)}`,
    })
  })

  it('names the host when the ask is about the network and comes without a command', () => {
    expect(
      mapApprovalRequest({
        kind: 'command',
        params: {
          itemId: 'net-1',
          command: null,
          networkApprovalContext: { host: 'example.com', protocol: 'https' },
        },
      }),
    ).toMatchObject({ kind: 'permissions', reason: 'Connect to example.com (https)' })
  })

  it('keeps a reason from reading as a tool call', () => {
    const reasonOf = (reason: string) =>
      mapApprovalRequest({
        kind: 'permissions',
        params: {
          threadId: 'thread-1',
          turnId: 'turn-1',
          itemId: 'permission-1',
          environmentId: null,
          startedAtMs: 1,
          cwd: 'D:\\repo',
          reason,
          permissions: requested,
        },
      }).reason
    expect(reasonOf('Read\n{"file_path":"README.md"}')).toBe(
      'Reason: Read\n{"file_path":"README.md"}',
    )
    expect(reasonOf('Network')).toBe('Reason: Network')
    expect(reasonOf('Fetch the font.\nThen build.')).toBe('Fetch the font.\nThen build.')
  })

  it('interrupts the exact turn after aborting its permission request', () => {
    expect(permissionInterruptParams('thread-1', 'turn-1')).toEqual({
      threadId: 'thread-1',
      turnId: 'turn-1',
    })
  })
})
