import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApprovalDecision, ApprovalMode, DomainEvent } from '@harness/contracts'
import {
  IconArrowUp as ArrowUp,
  IconAlertCircle as CircleAlert,
  IconSquare as Square,
  IconX as X,
} from '@tabler/icons-react'
import { parseFeedbackCommand } from '../../feedback-command.js'
import { parseSideChatCommand } from '../../side-chat-command.js'
import {
  appendBackgroundThreadDelta,
  appendThreadDelta,
  shouldDrainBackgroundDeltas,
  type PendingThreadDeltaBatch,
} from '../../thread-delta-buffer.js'
import {
  beginOptimisticTurn,
  emptyThread,
  reduce,
  reduceDeltas,
  reduceEventLog,
  removeOptimisticMessage,
  type ThreadState,
} from '../../../../ui/src/engine/lib/thread-store.js'
import { ThreadFrameStore } from '../../thread-frame-store.js'
import {
  IndeterminateRequestError,
  type Transport,
} from '../../../../ui/src/engine/lib/transport.js'
import { createWorkspaceLeases } from '../workspace-ownership.js'
import { IconMorph } from '../IconMorph.js'
import { SkeletonStatus, ThreadSkeleton } from '../Skeleton.js'
import { Thread } from '../Thread.js'
import { WorkspaceEmptyState } from './WorkspaceEmptyState.js'

export type SideChatParentStatus = 'idle' | 'working' | 'approval' | 'input' | 'failed'

export type SideChatPromptRequest = {
  parentThreadId: string
  text: string
  attachments: string[]
  request: number
}

export type SideChatStartOptions = {
  model?: string | undefined
  effort?: string | undefined
  serviceTier?: string | undefined
  approval?: ApprovalMode | undefined
}

type SequencedEvent = { event: DomainEvent; seq?: number | undefined }
type Submission = {
  text: string
  attachments: string[]
  clientSubmissionId: string
  options: SideChatStartOptions
}
let submissionSequence = 0
// App keeps the latest `/side` request after it is delivered, and every
// Temporary chat that mounts later receives it again. Each request is sent by
// the first view that handles it, so reopening the tab does not resend it.
const deliveredPromptRequests = new WeakSet<SideChatPromptRequest>()

// The same claim covers both panels. It exists before the server allocates its
// thread, so releasing it also covers a start whose reply never arrived.
const acquireSideChat = createWorkspaceLeases(
  (transport, viewId, childId) =>
    transport.request('sideChat.close', { threadId: childId ?? viewId }, viewId),
  () => `side-view:${crypto.randomUUID()}`,
)

export function WorkspaceSideChat(props: {
  active: boolean
  projectName?: string | undefined
  parentThreadId?: string | undefined
  parentStatus: SideChatParentStatus
  transport: Transport
  startOptions: SideChatStartOptions
  promptRequest?: SideChatPromptRequest | undefined
}) {
  const [draft, setDraft] = useState('')
  const [draftAttachments, setDraftAttachments] = useState<string[]>([])
  const [uncertainSubmission, setUncertainSubmission] = useState<Submission>()
  const uncertainSubmissionRef = useRef<Submission | undefined>(undefined)
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const [sideThreadId, setSideThreadId] = useState<string>()
  const [thread, setThread] = useState<ThreadState>(emptyThread)
  const [starting, setStarting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [error, setError] = useState<string>()
  const textarea = useRef<HTMLTextAreaElement>(null)
  const threadRef = useRef(thread)
  const activeRef = useRef(props.active)
  const flushDeltasRef = useRef<(() => void) | undefined>(undefined)
  const frameStoreRef = useRef<ThreadFrameStore | null>(null)
  frameStoreRef.current ??= new ThreadFrameStore(emptyThread)
  const sideThreadIdRef = useRef(sideThreadId)
  const sideParentRef = useRef<string | undefined>(undefined)
  const leaseRef = useRef<ReturnType<typeof acquireSideChat> | undefined>(undefined)
  const startPromiseRef = useRef<Promise<string> | undefined>(undefined)
  const generationRef = useRef(0)
  const lastSeqRef = useRef(0)
  const loadingHistoryRef = useRef(false)
  const historyBufferRef = useRef<SequencedEvent[]>([])
  activeRef.current = props.active
  sideThreadIdRef.current = sideThreadId

  const replaceThread = useCallback((next: ThreadState) => {
    threadRef.current = next
    frameStoreRef.current?.publish(next)
    setThread(next)
  }, [])

  const finishHistory = useCallback(
    (base: ThreadState) => {
      const buffered = historyBufferRef.current
      historyBufferRef.current = []
      loadingHistoryRef.current = false
      const next = reduceEventLog(base, buffered, lastSeqRef.current)
      for (const entry of buffered) {
        if (entry.seq !== undefined) lastSeqRef.current = Math.max(lastSeqRef.current, entry.seq)
      }
      replaceThread(next)
    },
    [replaceThread],
  )

  useEffect(() => {
    generationRef.current += 1
    const generation = generationRef.current
    sideThreadIdRef.current = undefined
    sideParentRef.current = props.parentThreadId
    startPromiseRef.current = undefined
    lastSeqRef.current = 0
    historyBufferRef.current = []
    loadingHistoryRef.current = false
    sendingRef.current = false
    setSending(false)
    uncertainSubmissionRef.current = undefined
    setUncertainSubmission(undefined)
    setSideThreadId(undefined)
    replaceThread(emptyThread)
    setStarting(false)
    setStopping(false)
    setError(undefined)

    return () => {
      if (generationRef.current === generation) generationRef.current += 1
      sideThreadIdRef.current = undefined
      leaseRef.current?.release()
      leaseRef.current = undefined
    }
  }, [props.parentThreadId, props.transport, replaceThread])

  useEffect(() => {
    let frame: number | undefined
    let pendingDeltas: PendingThreadDeltaBatch | undefined

    const flushDeltas = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = undefined
      if (!pendingDeltas || pendingDeltas.events.length === 0) return
      const deltas = pendingDeltas.events
      pendingDeltas = undefined
      const current = threadRef.current
      const next = reduceDeltas(current, deltas)
      threadRef.current = next
      frameStoreRef.current?.publish(next)
      // A normal delta changes only the live overlay. An early delta can add
      // the first row, which must mount the conversation container once.
      if (next.items !== current.items) setThread(next)
    }
    const apply = ({ event, seq }: SequencedEvent) => {
      if (seq !== undefined) {
        if (seq <= lastSeqRef.current) return
        lastSeqRef.current = seq
      }
      if (event.type === 'item.delta') {
        const active = activeRef.current
        pendingDeltas = active
          ? appendThreadDelta(pendingDeltas, event)
          : appendBackgroundThreadDelta(pendingDeltas, event)
        if (active) frame ??= requestAnimationFrame(flushDeltas)
        else if (shouldDrainBackgroundDeltas(pendingDeltas)) flushDeltas()
        return
      }
      flushDeltas()
      replaceThread(reduce(threadRef.current, event))
    }
    flushDeltasRef.current = flushDeltas

    const offEvents = props.transport.on('sideChat.event', ({ threadId, event, seq }) => {
      if (threadId !== sideThreadIdRef.current) return
      if (loadingHistoryRef.current) {
        historyBufferRef.current.push({ event, seq })
        return
      }
      apply({ event, seq })
    })
    const syncTail = () => {
      const id = sideThreadIdRef.current
      if (!id || loadingHistoryRef.current) return
      loadingHistoryRef.current = true
      historyBufferRef.current = []
      const afterSeq = lastSeqRef.current
      const generation = generationRef.current
      void props.transport
        .request('thread.history', { threadId: id, afterSeq })
        .then((history) => {
          if (generationRef.current !== generation || sideThreadIdRef.current !== id) return
          flushDeltas()
          let next = reduceEventLog(threadRef.current, history.events, afterSeq)
          for (const entry of history.events)
            lastSeqRef.current = Math.max(lastSeqRef.current, entry.seq)
          if (!history.running) next = { ...next, running: false, activeTurn: undefined }
          finishHistory(next)
        })
        .catch(() => {
          if (generationRef.current !== generation || sideThreadIdRef.current !== id) return
          flushDeltas()
          finishHistory(threadRef.current)
        })
    }
    const offGap = props.transport.onSequenceGap(syncTail)

    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      pendingDeltas = undefined
      if (flushDeltasRef.current === flushDeltas) flushDeltasRef.current = undefined
      offEvents()
      offGap()
    }
  }, [props.parentThreadId, props.transport, replaceThread, finishHistory])

  useEffect(() => {
    if (props.active) flushDeltasRef.current?.()
  }, [props.active])

  const ensureSideThread = useCallback(
    async (reconnect = false): Promise<string> => {
      const existing = sideThreadIdRef.current
      if (!reconnect) {
        if (startPromiseRef.current) return startPromiseRef.current
        if (existing) return existing
      }
      const parentThreadId = props.parentThreadId
      if (!parentThreadId || parentThreadId.startsWith('pending:')) {
        throw new Error('Start the main chat before opening a side chat.')
      }

      const generation = generationRef.current
      if (!existing) setStarting(true)
      if (existing) {
        flushDeltasRef.current?.()
        loadingHistoryRef.current = true
      }
      const lease = (leaseRef.current ??= acquireSideChat(props.transport, parentThreadId))
      const start = async (): Promise<string> => {
        const afterSeq = lastSeqRef.current
        // The server purges temporary chats on restart and closes a view whose
        // window stayed away. The reclaim decides whether the chat is still this
        // window's: it only re-attaches a view the server still holds.
        const reclaim = existing ? lease.id?.replace(/^side-view:/, 'side-reclaim:') : undefined
        const reclaimed = reclaim
          ? await props.transport
              .request('sideChat.start', { parentThreadId, ...props.startOptions }, reclaim)
              .catch(() => undefined)
          : undefined
        if (existing) {
          if (generationRef.current !== generation) return existing
          if (startPromiseRef.current !== pending) return startPromiseRef.current ?? existing
          if (!reclaimed) {
            // Another window may still hold the chat, or the reclaim failed in
            // passing: read what it said meanwhile. A gone chat rejects the read,
            // which starts nothing.
            const history = await props.transport
              .request('thread.history', { threadId: existing, afterSeq })
              .catch(() => undefined)
            if (generationRef.current !== generation || startPromiseRef.current !== pending)
              return existing
            let next = threadRef.current
            if (history) {
              next = reduceEventLog(next, history.events, afterSeq)
              for (const entry of history.events)
                lastSeqRef.current = Math.max(lastSeqRef.current, entry.seq)
              if (!history.running) next = { ...next, running: false, activeTurn: undefined }
            }
            finishHistory(next)
            return existing
          }
        }
        setError(undefined)
        const { threadId } =
          reclaimed ??
          (await props.transport
            .request('sideChat.start', { parentThreadId, ...props.startOptions }, lease.id)
            .catch((reason: unknown) => {
              // Only a start whose outcome is unknown may have made a chat this
              // view owns, so only that one is sent again on reconnect.
              if (!(reason instanceof IndeterminateRequestError) && leaseRef.current === lease) {
                leaseRef.current = undefined
                lease.release()
              }
              throw reason
            }))
        if (generationRef.current !== generation || sideParentRef.current !== parentThreadId) {
          throw new Error('Side chat was closed before it finished starting.')
        }
        if (startPromiseRef.current !== pending)
          return startPromiseRef.current ?? sideThreadIdRef.current ?? threadId
        lease.setResourceId(threadId)
        const sameChild = threadId === existing
        if (!sameChild) {
          historyBufferRef.current = []
          lastSeqRef.current = 0
        }
        sideThreadIdRef.current = threadId
        setSideThreadId(threadId)
        loadingHistoryRef.current = true
        const history = await props.transport.request(
          'thread.history',
          sameChild ? { threadId, afterSeq } : { threadId },
        )
        if (startPromiseRef.current !== pending || generationRef.current !== generation)
          return threadId
        let next = reduceEventLog(
          sameChild ? threadRef.current : emptyThread,
          history.events,
          sameChild ? afterSeq : 0,
        )
        for (const entry of history.events)
          lastSeqRef.current = Math.max(lastSeqRef.current, entry.seq)
        if (!history.running) next = { ...next, running: false, activeTurn: undefined }
        finishHistory(next)
        return threadId
      }
      const pending: Promise<string> = start()
        .catch((reason: unknown) => {
          if (generationRef.current === generation && startPromiseRef.current === pending) {
            finishHistory(threadRef.current)
          }
          throw reason
        })
        .finally(() => {
          if (startPromiseRef.current === pending) {
            startPromiseRef.current = undefined
            if (generationRef.current === generation) setStarting(false)
          }
        })
      startPromiseRef.current = pending
      return pending
    },
    [props.parentThreadId, props.startOptions, props.transport, finishHistory],
  )

  useEffect(() => {
    return props.transport.onState((state) => {
      if (state !== 'open' || !leaseRef.current) return
      const generation = generationRef.current
      void ensureSideThread(true).catch((reason) => {
        if (generationRef.current === generation)
          setError(reason instanceof Error ? reason.message : String(reason))
      })
    })
  }, [props.transport, ensureSideThread])

  // Opening the tab starts its chat at once. Switching the main chat under an
  // open tab does not: each side chat is a provider process of its own (about
  // 300 MB for Claude Code), most of them never used, so one there starts with
  // its first message instead.
  const startedOnOpenRef = useRef(false)
  useEffect(() => {
    if (!props.active) startedOnOpenRef.current = false
  }, [props.active])

  useEffect(() => {
    if (!props.active || !props.parentThreadId || props.parentThreadId.startsWith('pending:'))
      return
    if (startedOnOpenRef.current) return
    // One frame avoids starting a provider during React Strict Mode's
    // mount-cleanup-mount probe; the probe cancels this frame before it runs.
    const generation = generationRef.current
    const frame = requestAnimationFrame(() => {
      startedOnOpenRef.current = true
      void ensureSideThread().catch((reason) => {
        if (generationRef.current === generation)
          setError(reason instanceof Error ? reason.message : String(reason))
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [ensureSideThread, props.active, props.parentThreadId])

  const restoreDraft = useCallback((text: string, attachments: string[]) => {
    setDraft((current) => (current ? `${current}\n${text}` : text))
    setDraftAttachments((current) => [...new Set([...current, ...attachments])])
  }, [])

  const sendPrompt = useCallback(
    async (rawText: string, attachments: string[] = [], fromDraft = false, retry?: Submission) => {
      const text = rawText.trim()
      if (!text && attachments.length === 0) return
      if (
        sendingRef.current ||
        ((threadRef.current.running || uncertainSubmissionRef.current) && !retry)
      ) {
        if (!fromDraft) restoreDraft(rawText, attachments)
        setError('Temporary chat is still working. Your message is ready when it finishes.')
        return
      }
      if (parseSideChatCommand(text)) {
        if (!fromDraft) restoreDraft(rawText, attachments)
        setError('You are already in a temporary chat. Nested temporary chats are not available.')
        return
      }
      if (parseFeedbackCommand(text)) {
        if (!fromDraft) restoreDraft(rawText, attachments)
        setError('Use /feedback in the main chat.')
        return
      }

      const submission: Submission = retry ?? {
        text: rawText,
        attachments,
        clientSubmissionId: `side:${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${submissionSequence++}`}`,
        options: props.startOptions,
      }
      const { clientSubmissionId, options } = submission
      const generation = generationRef.current
      const parent = props.parentThreadId
      const isCurrent = () =>
        generationRef.current === generation && sideParentRef.current === parent
      sendingRef.current = true
      setSending(true)
      if (fromDraft) {
        setDraft('')
        setDraftAttachments([])
      }
      let optimisticTurnId: string | undefined
      let submitted = false
      try {
        const threadId = await ensureSideThread()
        if (!isCurrent()) return
        if (!retry) {
          const optimistic = beginOptimisticTurn(
            threadRef.current,
            text,
            clientSubmissionId,
            Date.now(),
            attachments,
          )
          optimisticTurnId = optimistic.activeTurn?.id
          replaceThread(optimistic)
        }
        submitted = true
        await props.transport.request('thread.sendTurn', {
          threadId,
          text,
          clientSubmissionId,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(options.model ? { model: options.model } : {}),
          ...(options.effort ? { effort: options.effort } : {}),
          ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
        })
        if (isCurrent()) {
          uncertainSubmissionRef.current = undefined
          setUncertainSubmission(undefined)
          setError(undefined)
        }
      } catch (reason) {
        if (!isCurrent()) return
        if ((submitted && reason instanceof IndeterminateRequestError) || retry) {
          uncertainSubmissionRef.current = submission
          setUncertainSubmission(submission)
          setError(
            'Delivery is unconfirmed. The message may already be running. Retry safely to confirm without sending it twice.',
          )
          return
        }
        const next = removeOptimisticMessage(threadRef.current, clientSubmissionId)
        replaceThread(
          next.activeTurn?.id === optimisticTurnId
            ? { ...next, running: false, activeTurn: undefined }
            : next,
        )
        restoreDraft(rawText, attachments)
        setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        if (isCurrent()) {
          sendingRef.current = false
          setSending(false)
        }
      }
    },
    [
      ensureSideThread,
      props.parentThreadId,
      props.startOptions,
      props.transport,
      replaceThread,
      restoreDraft,
    ],
  )

  useEffect(() => {
    const request = props.promptRequest
    if (!request || request.parentThreadId !== props.parentThreadId) return
    if (deliveredPromptRequests.has(request)) return
    // Like the start above, claim the request one frame later: React Strict
    // Mode's probe would otherwise claim it with a send its cleanup abandons.
    const frame = requestAnimationFrame(() => {
      deliveredPromptRequests.add(request)
      if (!request.text.trim() && request.attachments.length === 0) {
        textarea.current?.focus()
        return
      }
      void sendPrompt(request.text, request.attachments)
    })
    return () => cancelAnimationFrame(frame)
  }, [props.parentThreadId, props.promptRequest, sendPrompt])

  const submit = () => {
    if (
      (!draft.trim() && draftAttachments.length === 0) ||
      thread.running ||
      starting ||
      sending ||
      uncertainSubmission
    )
      return
    void sendPrompt(draft, draftAttachments, true)
  }

  const interrupt = () => {
    const threadId = sideThreadIdRef.current
    if (!threadId || stopping) return
    setStopping(true)
    const generation = generationRef.current
    void props.transport
      .request('thread.interrupt', { threadId })
      .catch((reason) => {
        if (generationRef.current === generation)
          setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (generationRef.current === generation) setStopping(false)
      })
  }

  const decide = useCallback(
    (id: string, decision: ApprovalDecision) => {
      const threadId = sideThreadIdRef.current
      if (!threadId) return
      const generation = generationRef.current
      void props.transport
        .request('thread.respondToApproval', { threadId, approvalId: id, decision })
        .catch((reason) => {
          if (generationRef.current === generation)
            setError(reason instanceof Error ? reason.message : String(reason))
        })
    },
    [props.transport],
  )

  const answer = useCallback(
    async (id: string, answers: Record<string, string[]>) => {
      const threadId = sideThreadIdRef.current
      if (!threadId) throw new Error('This temporary chat is no longer open.')
      const generation = generationRef.current
      try {
        await props.transport.request('thread.respondToUserInput', {
          threadId,
          requestId: id,
          answers,
        })
      } catch (reason) {
        if (generationRef.current === generation)
          setError(reason instanceof Error ? reason.message : String(reason))
        throw reason
      }
    },
    [props.transport],
  )

  if (!props.parentThreadId) {
    return (
      <WorkspaceEmptyState
        kind="chat"
        title="Start a chat first"
        detail="Temporary chat uses the active conversation without interrupting it."
      />
    )
  }

  const hasConversation = thread.items.length > 0 || thread.running
  const loadingConversation = !hasConversation && starting && !error

  return (
    <div className="workspace-side-chat">
      <div
        className="workspace-side-chat__conversation"
        aria-live="polite"
        aria-busy={loadingConversation}
      >
        {error ? (
          <div className="workspace-side-chat__error" role="alert">
            <CircleAlert size={13} aria-hidden />
            <span>{error}</span>
            {uncertainSubmission ? (
              <button
                type="button"
                disabled={sending}
                onClick={() =>
                  void sendPrompt(
                    uncertainSubmission.text,
                    uncertainSubmission.attachments,
                    false,
                    uncertainSubmission,
                  )
                }
              >
                Retry safely
              </button>
            ) : null}
          </div>
        ) : null}
        {hasConversation && props.active ? (
          <Thread
            frameStore={frameStoreRef.current}
            threadId={sideThreadId}
            keyboardActive={false}
            transport={props.transport}
            onDecide={decide}
            onAnswerUserInput={answer}
            inlineUserInput
          />
        ) : loadingConversation ? (
          <SkeletonStatus
            label="Starting temporary chat…"
            className="workspace-side-chat__skeleton"
          >
            <div aria-hidden>
              <ThreadSkeleton />
            </div>
          </SkeletonStatus>
        ) : !hasConversation && !starting ? (
          <WorkspaceEmptyState
            kind="chat"
            title="Start a temporary chat"
            detail="It uses the current conversation as hidden context and is erased when this tab closes."
          />
        ) : null}
      </div>

      {draftAttachments.length > 0 ? (
        <div className="chips" role="list" aria-label="Attached files">
          {draftAttachments.map((path) => (
            <span className="chip chip--file" role="listitem" key={path} title={path}>
              <span className="chip__label">{path.split(/[\\/]/).at(-1)}</span>
              <button
                className="chip__x"
                type="button"
                aria-label={`Remove ${path}`}
                onClick={() =>
                  setDraftAttachments((current) => current.filter((value) => value !== path))
                }
              >
                <X size={10} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      <div className="workspace-side-chat__composer">
        <textarea
          ref={textarea}
          rows={3}
          value={draft}
          aria-label="Message temporary chat"
          placeholder={starting ? 'Starting temporary chat…' : 'Do anything'}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
            event.preventDefault()
            submit()
          }}
        />
        <button
          type="button"
          aria-label={thread.running ? 'Stop temporary chat' : 'Send message'}
          disabled={
            thread.running
              ? !sideThreadId || stopping
              : (!draft.trim() && draftAttachments.length === 0) ||
                starting ||
                sending ||
                Boolean(uncertainSubmission)
          }
          onClick={thread.running ? interrupt : submit}
        >
          <IconMorph active={thread.running ? 1 : 0}>
            <ArrowUp size={15} aria-hidden />
            <Square size={12} fill="currentColor" aria-hidden />
          </IconMorph>
        </button>
      </div>
    </div>
  )
}
