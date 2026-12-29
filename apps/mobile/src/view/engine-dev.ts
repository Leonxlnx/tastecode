/**
 * What the desktop's step code needs of its `engine/core/dev` at run time. The bundler puts this
 * file in that one's place (metro.config.js): the whole of it would bring the protocol's schemas
 * into the app, which only reads their types.
 */
export { parseToolCall, toolArgumentSnippet } from '../../../ui/src/engine/lib/tool-call-text'
