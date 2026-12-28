/**
 * Creatify, a switch the chat box had until 2026-12-25: a message sent with it on carries a
 * marker the server takes off, naming the creative skills the app ships to the agent. Messages
 * sent that way are still in people's chats: sent again they go as they went, and one handed
 * back to its box comes without the marker, which is no file.
 */
import { CREATIFY_PATH, type ChatPart } from '@yolren/contracts'

/** A message that had Creatify on: its marker goes with it, as a file that is none. */
export const withCreatify = (parts: ChatPart[]): ChatPart[] => [
  ...parts,
  { file: { name: 'Creatify', path: CREATIFY_PATH } },
]

/** The same without its marker, for a box: no file was attached. */
export const withoutCreatify = (parts: ChatPart[]): ChatPart[] =>
  parts.filter((part) => !('file' in part && part.file.path === CREATIFY_PATH))
