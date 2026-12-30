import type { ChannelName, MethodName } from '@harness/contracts'

type Kind = 'read' | 'change' | 'decision' | 'terminal' | 'keyIn' | 'self'
type Entry = { kind: Kind; rule: string; person?: true; settings?: true }

// Only these operations cross the paired link. "person" gates new RPCs on
// other transports too. Existing clients retain their original access.
export const phonePolicy = {
  // Register notifications for this device.
  'alerts.local': { kind: 'self', rule: 'schema', person: true },
  'alerts.status': { kind: 'self', rule: 'schema', person: true },
  'alerts.register': { kind: 'self', rule: 'schema', person: true },
  'alerts.unregister': { kind: 'self', rule: 'schema', person: true },
  // A device can forget itself.
  'phone.leave': { kind: 'self', rule: 'schema', person: true },
  // Show host information and provide an emergency stop.
  'system.info': { kind: 'read', rule: 'schema' },
  'system.panicStop': { kind: 'decision', rule: 'schema' },
  // Use declared provider settings and computer-selected setup jobs.
  'providers.list': { kind: 'read', rule: 'schema' },
  'providers.roster': { kind: 'read', rule: 'schema' },
  'providers.launch': { kind: 'terminal', rule: 'providerCommand', settings: true },
  'providers.install': { kind: 'terminal', rule: 'providerCommand', settings: true },
  'providers.update': { kind: 'terminal', rule: 'providerCommand', settings: true },
  'providers.updates': { kind: 'read', rule: 'agent', settings: true },
  'providers.setRoster': { kind: 'change', rule: 'agent', settings: true },
  'providers.contextSettings': { kind: 'read', rule: 'agent', settings: true },
  'providers.updateContextSettings': { kind: 'change', rule: 'agent', settings: true },
  'providers.runtimeSettings': { kind: 'read', rule: 'agent', settings: true },
  'providers.updateRuntimeSettings': { kind: 'change', rule: 'agent', settings: true },
  'providers.accountRuntimeSettings': { kind: 'read', rule: 'agent', settings: true },
  'providers.updateAccountRuntimeSetting': { kind: 'change', rule: 'agent', settings: true },
  'providers.accountContextSettings': { kind: 'read', rule: 'agent', settings: true },
  'providers.updateAccountContextSettings': { kind: 'change', rule: 'agent', settings: true },
  // Select models offered by the computer.
  'models.list': { kind: 'read', rule: 'schema' },
  'models.hidden': { kind: 'read', rule: 'schema' },
  'models.setHidden': { kind: 'change', rule: 'schema' },
  // Keep chat defaults in sync.
  'composer.defaults': { kind: 'read', rule: 'schema' },
  'composer.setDefaults': { kind: 'change', rule: 'agent', settings: true },
  // Show the installed agent catalog.
  'acp.agents': { kind: 'read', rule: 'schema' },
  // Manage accounts using computer-owned homes.
  'accounts.list': { kind: 'read', rule: 'schema' },
  'accounts.setActive': { kind: 'change', rule: 'agent', settings: true },
  'accounts.detect': { kind: 'read', rule: 'agent', settings: true },
  'accounts.create': { kind: 'change', rule: 'offeredHome', settings: true },
  'accounts.rename': { kind: 'change', rule: 'agent', settings: true },
  'accounts.remove': { kind: 'change', rule: 'agent', settings: true },
  'accounts.pool': { kind: 'read', rule: 'agent', settings: true },
  // Sign in on the host without returning credentials.
  'auth.status': { kind: 'read', rule: 'schema' },
  'auth.startLogin': { kind: 'change', rule: 'agent', settings: true },
  'auth.cancelLogin': { kind: 'change', rule: 'agent', settings: true },
  'auth.useApiKey': { kind: 'keyIn', rule: 'agent', settings: true },
  'auth.signOut': { kind: 'change', rule: 'agent', settings: true },
  // Show project commands.
  'commands.list': { kind: 'read', rule: 'project' },
  // Find saved conversations.
  'search.sessions': { kind: 'read', rule: 'project' },
  // Read usage and reset history without spending a reset.
  'usage.summary': { kind: 'read', rule: 'schema' },
  'usage.history': { kind: 'read', rule: 'schema' },
  'usage.resetHistory': { kind: 'change', rule: 'schema' },
  // Choose and organize projects.
  'projects.list': { kind: 'read', rule: 'schema' },
  'projects.add': { kind: 'change', rule: 'chooseFolder' },
  'projects.browse': { kind: 'read', rule: 'chooseFolder' },
  'projects.pin': { kind: 'change', rule: 'project' },
  'projects.rename': { kind: 'change', rule: 'project' },
  'projects.remove': { kind: 'change', rule: 'project' },
  'projects.createChatFolder': { kind: 'change', rule: 'schema' },
  // Review files and confirm changes in a registered checkout.
  'workspace.info': { kind: 'read', rule: 'project' },
  'workspace.diff': { kind: 'read', rule: 'project' },
  'workspace.branches': { kind: 'read', rule: 'project' },
  'workspace.switchBranch': { kind: 'decision', rule: 'confirmed' },
  'workspace.createBranch': { kind: 'change', rule: 'confirmed' },
  'workspace.commit': { kind: 'change', rule: 'confirmed' },
  'workspace.commitFiles': { kind: 'change', rule: 'confirmed' },
  'workspace.undoCommit': { kind: 'decision', rule: 'confirmed' },
  'workspace.push': { kind: 'decision', rule: 'confirmed' },
  'workspace.stopWrites': { kind: 'decision', rule: 'project' },
  // Exchange bounded chat pictures.
  'attachments.saveImage': { kind: 'change', rule: 'image' },
  'attachments.read': { kind: 'read', rule: 'attachments' },
  // Choose a helper model and request suggestions.
  'backgroundModel.generateTitle': { kind: 'change', rule: 'schema' },
  'backgroundModel.generateCommitMessage': { kind: 'change', rule: 'project' },
  'backgroundModel.settings': { kind: 'read', rule: 'schema' },
  'backgroundModel.updateSettings': { kind: 'change', rule: 'schema' },
  // Read and control chats, including current decisions.
  'thread.history': { kind: 'read', rule: 'schema' },
  'thread.item': { kind: 'read', rule: 'schema' },
  'thread.turnDiff': { kind: 'read', rule: 'schema' },
  'thread.start': { kind: 'change', rule: 'project' },
  'thread.sendTurn': { kind: 'change', rule: 'attachments' },
  'thread.interrupt': { kind: 'decision', rule: 'schema' },
  'thread.queue': { kind: 'read', rule: 'schema' },
  'thread.deleteQueuedTurn': { kind: 'change', rule: 'schema' },
  'thread.moveQueuedTurn': { kind: 'change', rule: 'attachments' },
  'thread.steerQueuedTurn': { kind: 'change', rule: 'schema' },
  'thread.respondToApproval': { kind: 'decision', rule: 'schema' },
  'thread.respondToUserInput': { kind: 'decision', rule: 'schema' },
  'thread.setApproval': { kind: 'change', rule: 'schema' },
  'thread.settings': { kind: 'read', rule: 'schema' },
  'thread.setSettings': { kind: 'change', rule: 'schema' },
  'thread.changeProvider': { kind: 'change', rule: 'schema' },
  'thread.rename': { kind: 'change', rule: 'schema' },
  'thread.pin': { kind: 'change', rule: 'schema' },
  'thread.settle': { kind: 'change', rule: 'schema' },
  'thread.unsettle': { kind: 'change', rule: 'schema' },
  'thread.diff': { kind: 'read', rule: 'schema' },
  'thread.snooze': { kind: 'change', rule: 'schema' },
  'thread.unsnooze': { kind: 'change', rule: 'schema' },
  'thread.setKeepActive': { kind: 'change', rule: 'schema' },
  'thread.delete': { kind: 'change', rule: 'schema' },
  'thread.unsavedWork': { kind: 'read', rule: 'schema' },
  'thread.discardWorktree': { kind: 'change', rule: 'schema' },
  'thread.subagents': { kind: 'read', rule: 'schema' },
  'thread.subagentTranscript': { kind: 'read', rule: 'schema' },
  'thread.changesSince': { kind: 'read', rule: 'chatFiles' },
  'thread.changedSince': { kind: 'read', rule: 'schema' },
  'thread.seenChanges': { kind: 'read', rule: 'chatFiles' },
  'thread.markChanges': { kind: 'change', rule: 'chatFiles' },
  'thread.reviewHunk': { kind: 'change', rule: 'chatFiles' },
  'thread.reviewFile': { kind: 'change', rule: 'chatFiles' },
  'thread.undoReview': { kind: 'change', rule: 'schema' },
  'thread.undoTurnChanges': { kind: 'decision', rule: 'confirmed' },
  'thread.putBackTurnChanges': { kind: 'change', rule: 'schema' },
  'thread.checkpoints': { kind: 'read', rule: 'schema' },
  'thread.restore': { kind: 'decision', rule: 'confirmed' },
  'thread.undoRestore': { kind: 'decision', rule: 'confirmed' },
  // A person may type a check in this chat's own folder.
  'thread.setUntil': { kind: 'change', rule: 'chatCommand' },
  'thread.until': { kind: 'read', rule: 'schema' },
  'thread.stopUntil': { kind: 'decision', rule: 'schema' },
  'thread.checkTurn': { kind: 'change', rule: 'schema' },
  'thread.stopCheck': { kind: 'decision', rule: 'schema' },
  'thread.stopSubagent': { kind: 'decision', rule: 'schema' },
  // Use side conversations in a chat.
  'sideChat.start': { kind: 'change', rule: 'schema' },
  'sideChat.close': { kind: 'change', rule: 'schema' },
  // Share list preferences.
  'sidebar.settings': { kind: 'read', rule: 'schema' },
  'sidebar.updateSettings': { kind: 'change', rule: 'schema' },
  // Review and act on the confirmed pull request.
  'pullRequests.list': { kind: 'read', rule: 'schema' },
  'pullRequests.detail': { kind: 'read', rule: 'schema' },
  'pullRequests.files': { kind: 'read', rule: 'schema' },
  'pullRequests.image': { kind: 'read', rule: 'schema' },
  'pullRequests.forCheckout': { kind: 'read', rule: 'project' },
  'pullRequests.metadataOptions': { kind: 'read', rule: 'schema' },
  'pullRequests.create': { kind: 'change', rule: 'confirmed' },
  'pullRequests.checkout': { kind: 'decision', rule: 'confirmed' },
  'pullRequests.action': { kind: 'decision', rule: 'confirmed' },
  // Inspect and stop work in progress.
  'backgroundTasks.list': { kind: 'read', rule: 'schema' },
  'backgroundTasks.stop': { kind: 'decision', rule: 'schema' },
  // Manage schedules without disclosing their web addresses.
  'schedules.list': { kind: 'read', rule: 'schema' },
  'schedules.save': { kind: 'change', rule: 'project' },
  'schedules.setPaused': { kind: 'change', rule: 'schema' },
  'schedules.runNow': { kind: 'change', rule: 'schema' },
  'schedules.continueRun': { kind: 'change', rule: 'schema' },
  'schedules.endRun': { kind: 'decision', rule: 'schema' },
  'schedules.remove': { kind: 'change', rule: 'schema' },
  // Manage parallel chats in a listed project.
  'runGroups.list': { kind: 'read', rule: 'project' },
  'runGroups.status': { kind: 'read', rule: 'schema' },
  'runGroups.start': { kind: 'change', rule: 'project' },
  'runGroups.stop': { kind: 'decision', rule: 'schema' },
  'runGroups.keep': { kind: 'change', rule: 'schema' },
  'runGroups.removeCheckout': { kind: 'change', rule: 'schema' },
  // Share watched project tabs. Setup jobs stay with their device.
  'terminal.open': { kind: 'terminal', rule: 'project' },
  'terminal.watch': { kind: 'terminal', rule: 'knownTerminal', person: true },
  'terminal.unwatch': { kind: 'terminal', rule: 'knownTerminal', person: true },
  'terminal.list': { kind: 'terminal', rule: 'project', person: true },
  'terminal.scripts': { kind: 'terminal', rule: 'project', person: true },
  'terminal.run': { kind: 'terminal', rule: 'project', person: true },
  'terminal.input': { kind: 'terminal', rule: 'watchedTerminal' },
  'terminal.resize': { kind: 'terminal', rule: 'watchedTerminal' },
  'terminal.close': { kind: 'terminal', rule: 'knownTerminal' },
  'terminal.status': { kind: 'terminal', rule: 'knownTerminal' },
  // Manage reusable prompts.
  'savedPrompts.list': { kind: 'read', rule: 'schema' },
  'savedPrompts.save': { kind: 'change', rule: 'schema' },
  'savedPrompts.remove': { kind: 'change', rule: 'schema' },
  // Manage provider skills with opaque inventory IDs.
  'skills.list': { kind: 'read', rule: 'project' },
  'skills.setEnabled': { kind: 'change', rule: 'project' },
  'skills.installFromFolder': { kind: 'change', rule: 'project' },
  // Manage project servers using HTTPS and write-only headers.
  'mcp.list': { kind: 'read', rule: 'project' },
  'mcp.reconnect': { kind: 'change', rule: 'project' },
  'mcp.add': { kind: 'keyIn', rule: 'https' },
  'mcp.update': { kind: 'keyIn', rule: 'https' },
  'mcp.remove': { kind: 'change', rule: 'project' },
  'mcp.removeInherited': { kind: 'change', rule: 'project' },
  'mcp.reload': { kind: 'change', rule: 'project' },
  'mcp.startOAuth': { kind: 'change', rule: 'project' },
  'mcp.cancelOAuth': { kind: 'change', rule: 'project' },
  'mcp.signOut': { kind: 'change', rule: 'project' },
  // Share reply preferences.
  'agentNotes.settings': { kind: 'read', rule: 'schema' },
  'agentNotes.updateSettings': { kind: 'change', rule: 'schema' },
  // Share delegation preferences.
  'subagents.settings': { kind: 'read', rule: 'schema' },
  'subagents.updateSettings': { kind: 'change', rule: 'schema' },
  // Sync work preferences.
  'preferences.get': { kind: 'read', rule: 'schema', person: true },
  'preferences.update': { kind: 'change', rule: 'schema', person: true },
  // Manage the computer’s GitHub sign-in.
  'github.accounts': { kind: 'read', rule: 'schema', person: true },
  'github.login': { kind: 'change', rule: 'schema', person: true },
  'github.progress': { kind: 'read', rule: 'schema', person: true },
  'github.cancel': { kind: 'change', rule: 'schema', person: true },
  'github.switch': { kind: 'change', rule: 'schema', person: true },
  'github.logout': { kind: 'change', rule: 'schema', person: true },
  // Show activity totals.
  'profile.stats': { kind: 'read', rule: 'schema' },
} as const satisfies Partial<Record<MethodName, Entry>>

// Only changes visible in the companion can be broadcast or replayed.
export const phoneChannels = {
  'server.welcome': { kind: 'read', rule: 'publicFields' },
  'agentNotes.settings': { kind: 'read', rule: 'publicFields' },
  'subagents.settings': { kind: 'read', rule: 'publicFields' },
  'preferences.changed': { kind: 'read', rule: 'publicFields' },
  'github.changed': { kind: 'read', rule: 'publicFields' },
  'mcp.changed': { kind: 'read', rule: 'metadata' },
  'skills.changed': { kind: 'read', rule: 'publicFields' },
  'commands.changed': { kind: 'read', rule: 'publicFields' },
  'models.changed': { kind: 'read', rule: 'publicFields' },
  'accounts.changed': { kind: 'read', rule: 'publicFields' },
  'agentSettings.changed': { kind: 'read', rule: 'publicFields' },
  'thread.event': { kind: 'read', rule: 'publicFields' },
  'providerHistory.changed': { kind: 'read', rule: 'publicFields' },
  'sideChat.event': { kind: 'read', rule: 'publicFields' },
  'subagent.event': { kind: 'read', rule: 'publicFields' },
  'thread.queue': { kind: 'read', rule: 'publicFields' },
  'thread.untilChanged': { kind: 'read', rule: 'publicFields' },
  'backgroundTasks.changed': { kind: 'read', rule: 'publicFields' },
  'models.hidden': { kind: 'read', rule: 'publicFields' },
  'providers.roster': { kind: 'read', rule: 'publicFields' },
  'composer.defaults': { kind: 'read', rule: 'publicFields' },
  'thread.settings': { kind: 'read', rule: 'publicFields' },
  'thread.lifecycle': { kind: 'read', rule: 'publicFields' },
  'sidebar.settings': { kind: 'read', rule: 'publicFields' },
  'projects.changed': { kind: 'read', rule: 'publicFields' },
  'terminal.size': { kind: 'terminal', rule: 'watched' },
  'terminal.output': { kind: 'terminal', rule: 'watched' },
  'terminal.exit': { kind: 'terminal', rule: 'watched' },
  'savedPrompts.changed': { kind: 'read', rule: 'publicFields' },
  'schedules.changed': { kind: 'read', rule: 'publicFields' },
} as const satisfies Partial<Record<ChannelName, Entry>>

const entries = Object.entries(phonePolicy) as [MethodName, Entry][]
export const PHONE_METHODS: ReadonlySet<MethodName> = new Set(entries.map(([name]) => name))
export const PHONE_CHANNELS: ReadonlySet<string> = new Set(Object.keys(phoneChannels))
export const agentMethods = new Set(
  entries.filter(([, entry]) => entry.settings).map(([name]) => name),
)
export const personMethods = new Set(
  entries.filter(([, entry]) => entry.person).map(([name]) => name),
)

// Inspect structured fields only. An API-key capability or a password prompt
// is a boolean, never a secret. The fast negative path avoids decoding deltas.
const privateName =
  /api[_-]?key|(?:access|refresh|oauth|auth|id|bearer)?[_-]?token|(?:oauth|client)?[_-]?secret|password|authorization|headers|env|environment|credentialRef|authUrl/
const privateField = new RegExp('^(?:' + privateName.source + ')$', 'i')
const containsPrivateField = new RegExp('"(?:' + privateName.source + ')"\\s*:', 'i')
export function publicPhoneFrame(frame: string): string {
  if (!containsPrivateField.test(frame)) return frame
  return JSON.stringify(
    JSON.parse(frame, (key, value) =>
      privateField.test(key) && typeof value !== 'boolean' ? undefined : value,
    ),
  )
}
