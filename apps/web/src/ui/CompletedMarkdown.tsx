import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react'
import {
  Streamdown,
  defaultRehypePlugins,
  defaultRemarkPlugins,
  type BlockProps,
  type Components,
} from 'streamdown'
import 'streamdown/styles.css'
import { createMathPlugin } from '@streamdown/math'
import 'katex/dist/katex.min.css'
import { canRevealProjectFile, revealProjectFile } from '../bridge.js'
import {
  preserveProjectFileLinks,
  preserveRelativeLink,
  preservedRelativeLink,
  projectFileReference,
} from '../project-file-link.js'
import {
  isFileReference,
  isInlineFileReference,
  isInlineFolderReference,
} from './file-reference.js'
import { FileTypeIcon } from './FileTypeIcon.js'
import { shikiPlugin } from './highlighter.js'
import { STREAMDOWN_ICONS } from './streamdown-icons.js'
import {
  ChatImage,
  ChatImageContext,
  MarkdownImage,
  MarkdownImageContext,
} from './MarkdownImage.js'
import { MarkdownBlock, MarkdownCode, MarkdownPre } from './LargeCodeBlock.js'
import { finishedBlocks } from './finished-block-cache.js'
import { closedBlockCount, createBlockSplitter } from './markdown-blocks.js'
import { normalizeMathDelimiters } from './math-delimiters.js'

type InlineCodeProps = ComponentPropsWithoutRef<'code'> & { node?: unknown }

function InlineCode({ children, node: _node, ...props }: InlineCodeProps) {
  const projectPath = useContext(ProjectPathContext)
  const text = typeof children === 'string' ? children : undefined
  const file = text !== undefined && isInlineFileReference(text)
  const folder = text !== undefined && !file && isInlineFolderReference(text)
  if (text === undefined || (!file && !folder)) return <code {...props}>{children}</code>

  // A path the reply names in code opens like a file link when it resolves inside the project.
  const reference =
    projectPath && canRevealProjectFile ? projectFileReference(text, projectPath) : undefined
  if (projectPath && reference?.kind === 'safe') {
    return (
      <RevealProjectFileButton path={reference.path} projectPath={projectPath} iconPath={text}>
        {text}
      </RevealProjectFileButton>
    )
  }
  if (folder) return <code {...props}>{children}</code>

  return (
    <span className="md-file-ref">
      <FileTypeIcon path={text} />
      {text}
    </span>
  )
}

type RevealProjectFileButtonProps = {
  path: string
  projectPath: string
  /** The path as the reply wrote it, when that says more (a folder keeps its trailing slash). */
  iconPath?: string
  children: ReactNode
}

function RevealProjectFileButton({
  path,
  projectPath,
  iconPath,
  children,
}: RevealProjectFileButtonProps) {
  const [revealFailed, setRevealFailed] = useState(false)
  return (
    <button
      className="md-file-link md-file-link--action"
      type="button"
      title={revealFailed ? `Try showing ${path} again` : `Show ${path} in its folder`}
      onClick={() => {
        setRevealFailed(false)
        void revealProjectFile(path, projectPath).catch(() => setRevealFailed(true))
      }}
    >
      <FileTypeIcon path={iconPath ?? path} />
      {children}
      {revealFailed ? (
        <span className="md-file-link__reason" role="alert">
          Could not show file
        </span>
      ) : null}
    </button>
  )
}

type MarkdownLinkProps = ComponentPropsWithoutRef<'a'> & { node?: unknown }

const ProjectPathContext = createContext<string | undefined>(undefined)

function MarkdownLink({ children, href: source, node: _node, ...props }: MarkdownLinkProps) {
  const projectPath = useContext(ProjectPathContext)
  const images = useContext(MarkdownImageContext)
  const href = images && source ? repositoryLink(source, images.normalize) : source
  const fileLink = href ? localFileLink(href) : undefined
  if (fileLink) {
    if (projectPath) {
      // projectFileReference decodes the path itself, so it gets the still-encoded href.
      const reference = projectFileReference(fileLink.href, projectPath)
      if (reference?.kind === 'safe' && canRevealProjectFile) {
        return (
          <RevealProjectFileButton path={reference.path} projectPath={projectPath}>
            {children}
          </RevealProjectFileButton>
        )
      }
      if (reference?.kind === 'blocked') {
        // The grey link and its tooltip mark it on screen. The reason stays out of the
        // layout, so an answer citing many such files does not repeat it after every link.
        return (
          <span className="md-file-link md-file-link--blocked" title={reference.reason}>
            <FileTypeIcon path={reference.path} />
            {children}
            <span className="visually-hidden"> {reference.reason}</span>
          </span>
        )
      }
    }
    return (
      <span className="md-file-link" title={href}>
        <FileTypeIcon path={fileLink.path} />
        {children}
      </span>
    )
  }

  const external = href ? /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href) : false
  return (
    <a
      {...props}
      href={href}
      target={external ? '_blank' : props.target}
      rel={external ? 'noreferrer' : props.rel}
    >
      {children}
    </a>
  )
}

// PR text resolves a repository-relative link against the PR head, as it does for images.
function repositoryLink(href: string, normalize: (source: string) => string): string {
  const relative = preservedRelativeLink(href)
  if (relative === undefined) return href
  const [, path = '', suffix = ''] = /^([^?#]*)(.*)$/s.exec(relative) ?? []
  const resolved = normalize(path)
  return /^https:\/\//i.test(resolved) ? `${resolved}${suffix}` : href
}

const PRESERVED_FILE_PREFIX = '/__harness/project-file/'

type LocalFileLink = { href: string; path: string }

function localFileLink(href: string): LocalFileLink | undefined {
  const preserved = href.startsWith(PRESERVED_FILE_PREFIX)
  const original = preserved ? decodeHref(href.slice(PRESERVED_FILE_PREFIX.length)) : href
  // A literal ? or # ends the path; an encoded %23 is part of a file name, so cut before decoding.
  const target = original.replace(/[?#].*$/, '')
  const path = decodeHref(target)

  const localPath =
    preserved ||
    path.startsWith('/') ||
    path.startsWith('\\\\') ||
    /^file:\/\//i.test(path) ||
    /^[a-z]:[\\/]/i.test(path)
  if (!localPath) return undefined

  // Preserved links were file: URLs, drive or relative paths, so they stay file links without a known extension.
  return preserved || isFileReference(path) ? { href: target, path } : undefined
}

function decodeHref(href: string): string {
  try {
    return decodeURIComponent(href)
  } catch {
    // Keep the original href when an agent emits a malformed escape sequence.
    return href
  }
}

type MarkdownStrongProps = ComponentPropsWithoutRef<'strong'> & { node?: unknown }

function MarkdownStrong({ children, node: _node }: MarkdownStrongProps) {
  return <strong>{children}</strong>
}

const STREAMDOWN_COMPONENTS = {
  a: MarkdownLink,
  code: MarkdownCode,
  inlineCode: InlineCode,
  pre: MarkdownPre,
  strong: MarkdownStrong,
} satisfies Components
const IMAGE_COMPONENTS = { ...STREAMDOWN_COMPONENTS, img: MarkdownImage } satisfies Components
const CHAT_IMAGE_COMPONENTS = { ...STREAMDOWN_COMPONENTS, img: ChatImage } satisfies Components

type ImageTreeNode = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  value?: string
  children?: ImageTreeNode[]
  position?: { start: unknown; end: unknown }
}

function normalizeImageSources(normalize: (source: string) => string) {
  return (tree: ImageTreeNode) => {
    const pending = [tree]
    while (pending.length) {
      const node = pending.pop()!
      if (node.tagName === 'img' && typeof node.properties?.['src'] === 'string') {
        node.properties['src'] = normalize(node.properties['src'])
      }
      if (node.children) pending.push(...node.children)
    }
  }
}

function preserveRelativeLinks() {
  return (tree: ImageTreeNode) => {
    const pending = [tree]
    while (pending.length) {
      const node = pending.pop()!
      if (node.tagName === 'a' && typeof node.properties?.['href'] === 'string') {
        node.properties['href'] = preserveRelativeLink(node.properties['href'])
      }
      if (node.children) pending.push(...node.children)
    }
  }
}

type MarkdownTreeNode = { type: string; value?: string; children?: MarkdownTreeNode[] }

const FLOW_CONTAINERS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition'])

/** Raw HTML as the live parser shows it: inline tags as text, an HTML block as a paragraph. */
function literalHtmlNodes() {
  return (tree: MarkdownTreeNode) => {
    const pending = [tree]
    while (pending.length) {
      const node = pending.pop()!
      if (!node.children) continue
      const flow = FLOW_CONTAINERS.has(node.type)
      node.children = node.children.map((child) => {
        if (child.type !== 'html') return child
        const text = { type: 'text', value: child.value ?? '' }
        return flow ? { type: 'paragraph', children: [text] } : text
      })
      pending.push(...node.children)
    }
  }
}

const BLOCK_ELEMENTS = new Set([
  'blockquote',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'li',
  'ol',
  'p',
  'pre',
  'table',
  'ul',
])
const COLLAPSIBLE_WHITESPACE = /^[ \t\r\n]+$/

function isBlockElement(node: ImageTreeNode | undefined): boolean {
  return node?.type === 'element' && BLOCK_ELEMENTS.has(node.tagName ?? '')
}

/**
 * Chat replies show line breaks (white-space: pre-line), so the line endings
 * Markdown writes between blocks and after a hard break's <br> would show as
 * blank lines. Normal wrapping collapses them, so no other view changes.
 */
function dropFormattingLineEndings() {
  return (tree: ImageTreeNode) => {
    const pending = [tree]
    while (pending.length) {
      const node = pending.pop()!
      if (!node.children || node.tagName === 'pre') continue
      const kept: ImageTreeNode[] = []
      for (const [index, child] of node.children.entries()) {
        const previous = node.children[index - 1]
        if (child.type === 'text') {
          const value =
            previous?.tagName === 'br' ? child.value?.replace(/^\r?\n/, '') : child.value
          if (!value) continue
          if (
            COLLAPSIBLE_WHITESPACE.test(value) &&
            (isBlockElement(previous) || isBlockElement(node.children[index + 1]))
          )
            continue
          child.value = value
        }
        kept.push(child)
        pending.push(child)
      }
      node.children = kept
    }
  }
}

function isImageSpacing(node: ImageTreeNode): boolean {
  return (
    node.tagName === 'br' || (node.type === 'text' && COLLAPSIBLE_WHITESPACE.test(node.value ?? ''))
  )
}

/**
 * The images a paragraph ends with, and the paragraph's text before them, if
 * any: "Screenshots:" with the pictures on the lines below it.
 */
function trailingImages(
  node: ImageTreeNode,
): { images: ImageTreeNode[]; lead?: ImageTreeNode } | undefined {
  if (node.tagName !== 'p' || !node.children) return undefined
  let from = node.children.length
  while (from > 0) {
    const child = node.children[from - 1]!
    if (child.tagName !== 'img' && !isImageSpacing(child)) break
    from -= 1
  }
  const images = node.children.slice(from).filter((child) => child.tagName === 'img')
  if (!images.length) return undefined
  const lead = node.children.slice(0, from)
  while (lead.length && isImageSpacing(lead.at(-1)!)) lead.pop()
  return lead.length ? { images, lead: { ...node, children: lead } } : { images }
}

/**
 * Two or more images in a row, in one paragraph or in paragraphs of their own
 * (one block, see joinImageRuns), become one paragraph of images laid out as a
 * grid; the text a paragraph had before its images stays above them. A lone
 * image stays as it is.
 */
function groupImageParagraphs() {
  return (tree: ImageTreeNode) => {
    if (!tree.children) return
    const grouped: ImageTreeNode[] = []
    let run: ImageTreeNode[] = []
    let images: ImageTreeNode[] = []
    const flush = () => {
      if (images.length > 1) {
        grouped.push({
          type: 'element',
          tagName: 'p',
          properties: { className: ['md-image-grid'] },
          children: images,
          // Streamdown re-renders a paragraph only when its source span changes.
          position: { start: images[0]!.position?.start, end: run.at(-1)!.position?.end },
        })
      } else grouped.push(...run)
      run = []
      images = []
    }
    for (const child of tree.children) {
      const found = trailingImages(child)
      if (found?.lead && found.images.length > 1) {
        flush()
        grouped.push(found.lead)
      } else if (!found || found.lead) {
        if (images.length && isImageSpacing(child)) continue
        flush()
        grouped.push(child)
        continue
      }
      images.push(...found.images)
      run.push(child)
    }
    flush()
    tree.children = grouped
  }
}

const REMARK_PLUGINS = Object.values(defaultRemarkPlugins)
const LITERAL_HTML_REMARK_PLUGINS = [...REMARK_PLUGINS, literalHtmlNodes]
const { raw: RAW_HTML_REHYPE_PLUGIN, ...HARDENING_REHYPE_PLUGINS } = defaultRehypePlugins
const STREAMDOWN_PLUGINS = {
  code: shikiPlugin,
  // Single dollars stay text ("$5 and $10"); normalizeMathDelimiters turns real
  // formulas into $$ forms first. A formula KaTeX cannot parse shows its source.
  math: createMathPlugin({ singleDollarTextMath: false, errorColor: 'var(--text-3)' }),
}
const STREAMDOWN_CONTROLS = { code: true, table: true, mermaid: false }

/**
 * Which blocks a finished renderer has committed. Streamdown applies a new
 * text's blocks one commit after the text itself, so a renderer that was
 * given a reply's last words shows them only a commit later; this tells
 * when it does.
 */
class BlockCommits {
  private readonly shown: Array<string | undefined> = []
  private wanted: { text: string; blocks: readonly string[] } | undefined
  private notify: ((text: string) => void) | undefined

  commit(index: number, content: string): void {
    this.shown[index] = content
    this.check()
  }

  forget(index: number, content: string): void {
    if (this.shown[index] === content) this.shown[index] = undefined
  }

  /** Calls `notify` once, after the commit that shows all of `blocks`. */
  expect(text: string, blocks: readonly string[], notify: (text: string) => void): void {
    this.wanted = { text, blocks }
    this.notify = notify
    this.check()
  }

  stop(): void {
    this.wanted = undefined
    this.notify = undefined
  }

  private check(): void {
    const wanted = this.wanted
    const notify = this.notify
    if (!wanted || !notify) return
    if (wanted.blocks.some((block, index) => this.shown[index] !== block)) return
    this.stop()
    notify(wanted.text)
  }
}

const BlockCommitsContext = createContext<BlockCommits | undefined>(undefined)

/** A block that reports its commits to the renderer around it. */
const ReportedBlock = memo(function ReportedBlock(props: BlockProps) {
  const commits = useContext(BlockCommitsContext)
  const { index, content } = props
  useLayoutEffect(() => {
    commits?.commit(index, content)
    return () => commits?.forget(index, content)
  }, [commits, content, index])
  // Per block, so a streamed reply rewrites only the block that changed.
  const rendered = useMemo(() => normalizeMathDelimiters(content), [content])
  return <MarkdownBlock {...props} content={rendered} />
})

/** Full Markdown is loaded only for completed output that uses Markdown syntax.
 * Completed output skips Streamdown's repeated whole-string repair passes. */
export const CompletedMarkdown = memo(function CompletedMarkdown({
  text,
  projectPath,
  hidden = false,
  growing = false,
  onRendered,
  literalHtml = false,
}: {
  text: string
  projectPath?: string | undefined
  /** Rendered ahead, out of view: the live renderer still shows this reply. */
  hidden?: boolean
  /** The text is still streaming: only its closed blocks render. */
  growing?: boolean
  /**
   * Called with `text` after the commit that shows all of its blocks (not
   * while growing). Its identity should not change between renders.
   */
  onRendered?: ((text: string) => void) | undefined
  /** Shows raw HTML outside code as its source text instead of rendering it. */
  literalHtml?: boolean | undefined
}) {
  const renderedText = useMemo(() => preserveProjectFileLinks(text), [text])
  // Per renderer: a text that grows is split again only from its open tail.
  const [splitBlocks] = useState(createBlockSplitter)
  const closed = useMemo(() => {
    if (!growing) return undefined
    const blocks = splitBlocks(renderedText)
    const settled = blocks.slice(0, closedBlockCount(blocks))
    return { source: settled.join(''), blocks: settled }
  }, [growing, renderedText, splitBlocks])
  const source = closed ? closed.source : renderedText
  // A finished text gets the blocks a renderer that never saw it would give it:
  // the shared cache hands them to every later mount, so they must not depend
  // on how this renderer's split grew. Kept here too, for a text too large to cache.
  const finished = useMemo(() => {
    if (growing) return undefined
    let blocks: string[] | undefined
    return () => (blocks ??= finishedBlocks(renderedText, (text) => createBlockSplitter()(text)))
  }, [growing, renderedText])
  // Streamdown asks for the blocks of exactly the source it is given.
  const parseBlocks = useCallback(
    (markdown: string) => {
      if (closed?.source === markdown) return closed.blocks
      if (finished && markdown === renderedText) return finished()
      return splitBlocks(markdown)
    },
    [closed, finished, renderedText, splitBlocks],
  )
  const [commits] = useState(() => new BlockCommits())
  // After the blocks' own layout effects: a commit that already shows every
  // block reports at once.
  useLayoutEffect(() => {
    if (!onRendered || growing) commits.stop()
    else commits.expect(text, parseBlocks(renderedText), onRendered)
  }, [commits, growing, onRendered, parseBlocks, renderedText, text])
  const imageSource = useContext(MarkdownImageContext)
  const chatImages = useContext(ChatImageContext)
  const rehypePlugins = useMemo(() => {
    const plugins = Object.values(HARDENING_REHYPE_PLUGINS)
    // Resolve repository- and project-relative paths after raw HTML parsing,
    // before the existing sanitizer/hardener can discard an origin-less URL.
    plugins.unshift(preserveRelativeLinks)
    if (imageSource) plugins.unshift([normalizeImageSources, imageSource.normalize])
    // Literal HTML leaves no raw HTML for rehype-raw to parse.
    if (!literalHtml) plugins.unshift(RAW_HTML_REHYPE_PLUGIN!)
    // After the sanitizer, which would drop the grid's class.
    plugins.push(groupImageParagraphs, dropFormattingLineEndings)
    return plugins
  }, [imageSource, literalHtml])

  return (
    <ProjectPathContext.Provider value={projectPath}>
      <BlockCommitsContext.Provider value={commits}>
        <Streamdown
          BlockComponent={ReportedBlock}
          className={hidden ? 'md md-ahead' : 'md'}
          // Streaming mode keeps per-block rendering. Without `animated`,
          // Streamdown applies a changed text's blocks in a transition, so new
          // blocks render in slices instead of one task.
          mode="streaming"
          isAnimating={false}
          parseIncompleteMarkdown={false}
          parseMarkdownIntoBlocksFn={parseBlocks}
          plugins={STREAMDOWN_PLUGINS}
          controls={STREAMDOWN_CONTROLS}
          icons={STREAMDOWN_ICONS}
          components={
            imageSource
              ? IMAGE_COMPONENTS
              : chatImages
                ? CHAT_IMAGE_COMPONENTS
                : STREAMDOWN_COMPONENTS
          }
          remarkPlugins={literalHtml ? LITERAL_HTML_REMARK_PLUGINS : REMARK_PLUGINS}
          rehypePlugins={rehypePlugins}
        >
          {source}
        </Streamdown>
      </BlockCommitsContext.Provider>
    </ProjectPathContext.Provider>
  )
})
