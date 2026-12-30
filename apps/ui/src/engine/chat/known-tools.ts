/**
 * What the tools of any agent are called in a row, where a tool's own name says it in no words a
 * person has: `write_stdin`, `get_command_or_subagent_output`, `target_file`. Each agent gives the
 * same few tools other names and names their fields its own way, so both are read here loosely;
 * nothing asks which agent it is. A tool not listed is called by its own name, made readable.
 */
import type { ChatToolKind } from '@yolren/contracts'
import { grepWords } from './search-words'
import { TOOL } from './words'

export type Words = { tool: ChatToolKind; title: string; detail?: string }
type Fields = Record<string, unknown>
/** How items.ts writes a path, an address and a line. */
export type Say = {
  cwd: string
  file(path: string): string
  site(url: string): string
  line(text: string): string
}

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
/** The first of these fields with words in it. */
const first = (fields: Fields, ...names: string[]): string => {
  for (const name of names) {
    const value = fields[name]
    const said = str(Array.isArray(value) ? value[0] : value)
    if (said) return said
  }
  return ''
}
const FILE = [
  'file_path',
  'filePath',
  'target_file',
  'absolute_path',
  'notebook_path',
  'path',
  'filename',
  'file',
]
const FOLDER = ['target_directory', 'dir_path', 'directory', 'folder', 'path', 'dir', 'uri']
const LOOK_FOR = ['pattern', 'query', 'regex', 'glob_pattern', 'search', 'q']

/** What was typed into a running command, as keys and words: nothing for a mere look at it. */
function typed(fields: Fields): Words {
  const raw = fields['chars'] ?? fields['input'] ?? fields['text'] ?? fields['data']
  const chars = typeof raw === 'string' ? raw : ''
  if (!chars) return { tool: 'other', title: TOOL.waitCommand }
  // Ctrl+C, Ctrl+D and Ctrl+\ end it.
  // oxlint-disable-next-line no-control-regex -- keys are control characters.
  if (/^[\u0003\u0004\u001c\r\n]+$/.test(chars) && /[^\r\n]/.test(chars))
    return { tool: 'other', title: TOOL.stopCommand }
  // oxlint-disable-next-line no-control-regex -- the same.
  const words = chars.replace(/\u001b\[?[A-Z~\d;]*|[\u0000-\u001f\u007f]+/g, ' ').trim()
  return { tool: 'other', title: TOOL.typeCommand, detail: words }
}

/** A step of Codex's kind of web search: a search, a page opened, words looked for on one. */
function online(fields: Fields, say: Say): Words {
  const inner = fields['action']
  const action = inner && typeof inner === 'object' ? { ...fields, ...(inner as Fields) } : fields
  const url = first(action, 'url')
  const query = first(action, 'query', 'queries', 'q', 'search_term')
  if (url && !query) {
    const words = first(action, 'pattern')
    const page = say.site(url)
    if (words) return { tool: 'web', title: TOOL.search, detail: `${say.line(words)} on ${page}` }
    return { tool: 'web', title: TOOL.fetch, detail: page }
  }
  return { tool: 'web', title: TOOL.webSearch, detail: say.line(query) }
}

type Reader = (fields: Fields, say: Say) => Words
const always =
  (tool: ChatToolKind, title: string): Reader =>
  () => ({ tool, title })

const READERS: [names: string, words: Reader][] = [
  ['write_stdin send_stdin', typed],
  // A look at work under way: its command has a row of its own.
  ['bash_output read_terminal get_terminal_output', always('other', TOOL.waitCommand)],
  [
    'task_output get_task_output get_command_or_subagent_output command_status',
    always('other', TOOL.checkWork),
  ],
  [
    'js js_repl node_repl repl run_code execute_code code_interpreter',
    always('other', TOOL.script),
  ],
  ['tool undefined unknown null other', always('other', TOOL.some)],
  ['kill_shell kill_bash kill_terminal kill_command', always('other', TOOL.stopCommand)],
  ['task_stop kill_task kill_command_or_subagent', always('other', TOOL.stopWork)],
  ['sleep', always('other', TOOL.pause)],
  [
    'wait',
    (fields) => ({
      tool: 'other',
      title: !fields['cell_id']
        ? TOOL.pause
        : fields['terminate'] === true
          ? TOOL.stopCommand
          : TOOL.waitCommand,
    }),
  ],
  [
    'read_file read_text_file view_file open_file read_many_files read view',
    (fields, say) => ({
      tool: 'read',
      title: TOOL.read,
      detail: say.file(first(fields, ...FILE, 'paths', 'uri')),
    }),
  ],
  // The change itself is a row with its lines; this is one that has none of them to show.
  [
    'search_replace str_replace str_replace_editor edit_file replace_in_file multi_edit notebook_edit',
    (fields, say) => ({ tool: 'edit', title: TOOL.edit, detail: say.file(first(fields, ...FILE)) }),
  ],
  [
    'write_file create_file write_to_file',
    (fields, say) => ({
      tool: 'edit',
      title: TOOL.write,
      detail: say.file(first(fields, ...FILE)),
    }),
  ],
  [
    'list_dir list_directory list_files listed_files list_folder ls list',
    (fields, say) => {
      const folder = say.file(first(fields, ...FOLDER))
      return { tool: 'search', title: TOOL.list, detail: folder === '.' ? '' : folder }
    },
  ],
  [
    'grep grep_search rip_grep search_files search_file_content code_search codebase_search semantic_search glob find_files file_search searched',
    (fields, say) => {
      const pattern = first(fields, ...LOOK_FOR)
      const place = first(fields, 'path', 'target_directory', 'dir_path', 'directory')
      const words = pattern && grepWords(pattern, place, say.cwd)
      return { tool: 'search', title: TOOL.search, detail: say.line(words) }
    },
  ],
  ['web_search search_web google_web_search web_search_call', online],
  [
    'web_fetch fetch fetch_url read_url browse_page open_page',
    (fields, say) => ({
      tool: 'web',
      title: TOOL.fetch,
      detail: say.site(first(fields, 'url', 'uri', 'urls') || say.line(first(fields, 'prompt'))),
    }),
  ],
  [
    'view_image image_view look_at_image',
    (fields, say) => ({
      tool: 'read',
      title: TOOL.picture,
      detail:
        say
          .file(first(fields, ...FILE))
          .split(/[\\/]/)
          .pop() ?? '',
    }),
  ],
  [
    'image_generation image_generated image_gen generate_image',
    (fields, say) => ({
      tool: 'other',
      title: TOOL.makePicture,
      detail: say.line(first(fields, 'prompt', 'description')),
    }),
  ],
  [
    'todo_write write_todos update_todo_list todo_read update_plan task_create task_update task_list task_get',
    (fields, say) => ({
      tool: 'other',
      title: TOOL.todos,
      detail: say.line(first(fields, 'subject')),
    }),
  ],
  [
    'spawn_agent spawn_subagent',
    (fields, say) => ({
      tool: 'agent',
      title: TOOL.agent,
      detail: say.line(first(fields, 'description', 'task_name', 'message', 'prompt')),
    }),
  ],
  [
    'send_message send_input followup_task',
    (fields, say) => ({
      tool: 'other',
      title: TOOL.tellAgent,
      detail: say.line(first(fields, 'summary', 'message', 'text', 'prompt')),
    }),
  ],
  ['wait_agent wait_agents', always('other', TOOL.waitAgents)],
  ['close_agent interrupt_agent stop_agent', always('other', TOOL.stopAgent)],
  ['ask_user ask_question request_user_input question', always('other', TOOL.question)],
  ['exit_plan_mode', always('other', TOOL.plan)],
  ['hook_prompt', always('other', TOOL.hook)],
  ['enter_review_mode', always('other', TOOL.reviewStarts)],
  ['exit_review_mode', always('other', TOOL.reviewEnds)],
  [
    'tool_search search_tools tool_search_call',
    (fields, say) => ({
      tool: 'other',
      title: TOOL.findTools,
      detail: say.line(first(fields, 'query')),
    }),
  ],
]

/** A name however an agent spells it: `ReadFile`, `read_file` and "Read file" are one. */
const keyOf = (name: string) =>
  name
    .replace(/^functions\./, '')
    .replace(/[\s_-]+/g, '')
    .toLowerCase()

const KNOWN = new Map(
  READERS.flatMap(([names, read]) => names.split(' ').map((name) => [keyOf(name), read] as const)),
)

/** The words for a tool that agents know by many names; undefined for any other. */
export function knownTool(name: string, fields: Fields, say: Say): Words | undefined {
  const said = KNOWN.get(keyOf(name))?.(fields, say)
  if (!said) return undefined
  const { detail, ...words } = said
  return detail ? { ...words, detail } : words
}

/** A name with what it is on in it ("Read src/a.ts", "Listed src", "Web search: tide tables"): how
    some agents write their step. The tool, and the field it stands for. Only where it says so
    without a doubt: "List issues" and "Search the docs" name a tool, no folder and no words. */
const LABELS: [RegExp, tool: string, field: string][] = [
  [/^(?:read|reading)(?: file)?:? (\S+|.*(?:[\\/]|\.\w{1,6}$).*)$/i, 'read', 'path'],
  [/^view(?:ed|ing)?(?: file)?:? (.*(?:[\\/]|\.\w{1,6}$).*)$/i, 'read', 'path'],
  [/^(?:listed(?: files)?|list(?:ing)? files)(?: in)?:? (\S+|.*[\\/].*)$/i, 'list', 'path'],
  [/^list(?:ing)?(?: in)?:? (.*[\\/].*)$/i, 'list', 'path'],
  [/^search(?:ed|ing)?(?: for)?:? "([^"]+)"$/i, 'grep', 'pattern'],
  [/^searched:? (?!for |the |")(.+)$/i, 'grep', 'pattern'],
  [/^(?:fetch|fetched|fetching):? (https?:\/\/\S+)$/i, 'fetch', 'url'],
  [/^(?:edit|editing|edited):? (\S*[\\/.]\S+)$/i, 'edit_file', 'path'],
  [/^(?:write|writing|wrote):? (\S*[\\/.]\S+)$/i, 'write_file', 'path'],
  // An address or a file alone, which agents name the steps by that open them.
  [/^(https?:\/\/\S+)$/i, 'fetch', 'url'],
  [
    /^((?:[a-z]:[\\/]|(?:~|\.\.?)?\/)\S+|\S+\.(?:md|txt|json|[jt]sx?|css|html|py|rs|go|java|ya?ml|toml))$/i,
    'read',
    'path',
  ],
  [/^web search:? "?(.+?)"?$/i, 'web_search', 'query'],
]

/** A name is a line; a longer one is a text that these would read for too long. */
const LABEL_MOST = 400
/** The words for a step whose name carries its object already. */
export function labelledTool(name: string, fields: Fields, say: Say): Words | undefined {
  if (name.length > LABEL_MOST) return undefined
  for (const [label, tool, field] of LABELS) {
    const on = label.exec(name)?.[1]
    if (on) return knownTool(tool, { ...fields, [field]: on }, say)
  }
  return undefined
}

/** Steps that only look whether something under way is done: no work of their own. */
const POLLS = new Set<string>([TOOL.waitCommand, TOOL.checkWork, TOOL.pause, TOOL.waitAgents])
export const isPoll = (step: { title: string; tool: string }) =>
  step.tool === 'other' && POLLS.has(step.title)

/** What an agent's own programs write over the output of a command under way. */
const ABOUT_IT =
  /^(?:Script (?:running|completed)\b.*|Process (?:running|exited)\b.*|Chunk ID:.*|Wall time\b.*|Original token count:.*|Output:|)$/
/** Whether a look at work under way brought nothing that it printed. */
export const sawNothing = (output: string | undefined) =>
  !output || output.split('\n').every((line) => ABOUT_IT.test(line.trim()))

/* ---------- A script that calls the tools ---------- */

/** What a script an agent wrote does with its tools: the commands it runs, and the names of the
    tools it calls in order. */
export type ScriptCalls = { commands: string[]; tools: string[]; patched?: string }

const CALLS = /\btools\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*["']([\w$.-]+)["']\s*\])\s*\(/g
const COMMAND =
  /(?:^|[{,\s])["']?(?:cmd|command)["']?\s*:\s*(?:String\.raw\s*)?(`(?:\\[\s\S]|[^`\\])*`|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*')/g
const PATCHED = /\*\*\* (?:Add|Update|Delete) File: ([^\n\\]+(?:\\(?!n)[^\n\\]+)*)/
/** How much of a script is read for its words. */
const SCRIPT = 20_000

/** The first file a patch in a text changes. */
export const patchedFile = (text: string) => PATCHED.exec(text.slice(0, SCRIPT))?.[1]?.trim()

/** The text a quoted piece of a script stands for. */
function literal(quoted: string): string {
  return quoted
    .slice(1, -1)
    .replace(/\\(u[\da-f]{4}|\r?\n|[\s\S])/gi, (_all, code: string) =>
      code === 'n' || code === 'r'
        ? '\n'
        : code === 't'
          ? ' '
          : /^\r?\n$/.test(code)
            ? ''
            : /^u[\da-f]{4}$/i.test(code)
              ? String.fromCharCode(parseInt(code.slice(1), 16))
              : code,
    )
    .trim()
}

/**
 * Some agents run their tools from a script they write (`await tools.exec_command({cmd: "…"})`)
 * and send it as one call with the script as its text. Undefined for a text that calls none.
 */
export function scriptCalls(text: string): ScriptCalls | undefined {
  const script = text.slice(0, SCRIPT)
  const tools = [...script.matchAll(CALLS)].map((found) => found[1] ?? found[2]!)
  if (tools.length === 0) return undefined
  const commands = [...script.matchAll(COMMAND)].map((found) => literal(found[1]!)).filter(Boolean)
  const patched = patchedFile(script)
  return { tools, commands, ...(patched ? { patched } : {}) }
}
