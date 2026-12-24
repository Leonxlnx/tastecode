import { existsSync, realpathSync, statSync } from 'node:fs'
import { readDesignArtifact, writeDesignArtifact } from './artifact-store.js'
import {
  containedWorkspaceFile,
  normalizeWorkspaceFile,
  readWorkspaceFile,
  workspaceEntries,
} from './workspace-files.js'
import path from 'node:path'
import { staysOnThisComputerSync } from '@harness/proc/network-links'
import { readRasterMetadata } from './raster-metadata.js'
import type { PageBlueprint } from './page.js'
import { member, optionalString, record, string, strings } from './parse.js'

const ASSET_KINDS = ['image', 'illustration', 'video', 'icon', 'font', 'component', 'data'] as const
const ASSET_STATUSES = ['existing', 'needed', 'ready'] as const
const SOURCE_KINDS = ['project', 'user', 'origin-kit', 'generated', 'external'] as const
const ASSET_ROLES = [
  'photography',
  'product_image',
  'editorial_illustration',
  'interface_capture',
  'functional_icon',
  'logo',
  'data_diagram',
  'video',
  'font',
  'component',
  'data',
] as const

export type AssetKind = (typeof ASSET_KINDS)[number]
export type AssetStatus = (typeof ASSET_STATUSES)[number]
export type AssetSourceKind = (typeof SOURCE_KINDS)[number]
export type AssetRole = (typeof ASSET_ROLES)[number]

const RASTER_VISUAL_ROLES = new Set<AssetRole>([
  'photography',
  'product_image',
  'editorial_illustration',
  'interface_capture',
])
const SVG_ROLES = new Set<AssetRole>(['functional_icon', 'logo', 'data_diagram'])
const GENERATED_FUNCTIONAL_ROLES = new Set<AssetRole>([
  'interface_capture',
  'functional_icon',
  'logo',
  'data_diagram',
])
const PRODUCTION_RASTER_SOURCES = new Set<AssetSourceKind>(['generated', 'external'])

export interface DesignAsset {
  id: string
  kind: AssetKind
  status: AssetStatus
  purpose: string
  requirements: string[]
  role?: AssetRole
  sectionIds?: string[]
  aspectRatio?: string
  composition?: string
  source?: {
    kind: AssetSourceKind
    reference: string
    license?: string
    contentType?: string
  }
  destination?: string
}

export interface AssetManifest {
  version: 1
  assets: DesignAsset[]
}

export function parseAssetManifest(value: unknown): AssetManifest {
  const manifest = record(value, 'asset manifest')
  if (manifest.version !== 1) throw new Error('asset manifest version must be 1')
  if (!Array.isArray(manifest.assets)) throw new Error('assets must be an array')
  if (manifest.assets.length > 256) throw new Error('asset manifest exceeds 256 records')

  const assets = manifest.assets.map((value, index) => {
    const asset = record(value, `assets[${index}]`)
    const status = member(asset.status, ASSET_STATUSES, `assets[${index}].status`)
    const source = optionalSource(asset.source, `assets[${index}].source`)
    const destination = optionalString(asset.destination, `assets[${index}].destination`)
    const role =
      asset.role === undefined
        ? undefined
        : member(asset.role, ASSET_ROLES, `assets[${index}].role`)
    const sectionIds =
      asset.sectionIds === undefined
        ? undefined
        : strings(asset.sectionIds, `assets[${index}].sectionIds`)
    const aspectRatio = optionalString(asset.aspectRatio, `assets[${index}].aspectRatio`)
    const composition = optionalString(asset.composition, `assets[${index}].composition`)
    // Model-authored and later handed to the Build agent as a write target:
    // absolute paths and .. segments must never leave the workspace.
    if (destination !== undefined && !normalizeWorkspaceFile(destination)) {
      throw new Error(`assets[${index}].destination must stay inside the workspace`)
    }

    if (status === 'ready' && (!source || !destination)) {
      throw new Error(`assets[${index}] ready assets require source and destination`)
    }
    if (status === 'existing' && !source) {
      throw new Error(`assets[${index}] existing assets require a source`)
    }
    if (status === 'ready' && source?.kind === 'external' && !source.license) {
      throw new Error(`assets[${index}] ready external assets require a license`)
    }
    if (aspectRatio) {
      const parts = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(aspectRatio)
      if (
        !parts ||
        !parts.slice(1).every((part) => Number.isFinite(Number(part)) && Number(part) > 0)
      ) {
        throw new Error(`assets[${index}].aspectRatio must use positive width:height`)
      }
    }

    return {
      id: string(asset.id, `assets[${index}].id`),
      kind: member(asset.kind, ASSET_KINDS, `assets[${index}].kind`),
      status,
      purpose: string(asset.purpose, `assets[${index}].purpose`),
      requirements: strings(asset.requirements, `assets[${index}].requirements`),
      ...(role ? { role } : {}),
      ...(sectionIds ? { sectionIds } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(composition ? { composition } : {}),
      ...(source ? { source } : {}),
      ...(destination ? { destination } : {}),
    }
  })

  if (new Set(assets.map((asset) => asset.id)).size !== assets.length) {
    throw new Error('asset ids must be unique')
  }

  return { version: 1, assets }
}

/**
 * Cross-artifact validation for the Asset phase. The loose parser above stays
 * backwards compatible for persisted manifests; new phase output must prove
 * exact page coverage and enough visual intent for Build to use the real asset.
 */
export function validateAssetManifestForPage(
  manifest: AssetManifest,
  page: PageBlueprint,
  workspacePath?: string,
  suppliedReferences: readonly string[] = [],
): AssetManifest {
  const workspaceRoot = workspacePath ? realpathSync(workspacePath) : undefined
  if (workspaceRoot) manifest = expandFontDirectories(manifest, workspaceRoot)
  const expected = new Map<string, { kind: 'asset' | 'component'; sectionIds: Set<string> }>()
  for (const section of page.sections) {
    for (const [kind, ids] of [
      ['asset', section.assetNeeds],
      ['component', section.componentNeeds],
    ] as const) {
      for (const id of ids) {
        const previous = expected.get(id)
        if (previous && previous.kind !== kind) {
          throw new Error(`page need ${id} cannot be both an asset and a component`)
        }
        const entry = previous ?? { kind, sectionIds: new Set<string>() }
        entry.sectionIds.add(section.id)
        expected.set(id, entry)
      }
    }
  }

  // Brand fonts can serve several sections without a separate page-level asset need.
  const pageSectionIds = new Set(page.sections.map(({ id }) => id))
  for (const asset of manifest.assets) {
    if (asset.kind !== 'font' || asset.role !== 'font' || expected.has(asset.id)) continue
    if (!asset.sectionIds?.length || asset.sectionIds.some((id) => !pageSectionIds.has(id))) {
      throw new Error(`font asset ${asset.id} must name existing consuming page sections`)
    }
    expected.set(asset.id, { kind: 'asset', sectionIds: new Set(asset.sectionIds) })
  }

  const actualIds = new Set(manifest.assets.map(({ id }) => id))
  const missing = [...expected.keys()].filter((id) => !actualIds.has(id)).sort()
  const extra = manifest.assets
    .map(({ id }) => id)
    .filter((id) => !expected.has(id))
    .sort()
  if (missing.length || extra.length) {
    throw new Error(
      [
        'asset manifest must match page needs exactly',
        missing.length ? `missing: ${missing.join(', ')}` : '',
        extra.length ? `extra: ${extra.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; '),
    )
  }

  const suppliedReferenceFiles = new Map<string, string>(
    suppliedReferences.map((filePath, index) => {
      if (!existsSync(filePath) || !statSync(filePath).isFile()) {
        throw new Error(`supplied reference user-reference-${index + 1} does not exist`)
      }
      return [`user-reference-${index + 1}`, realpathSync(filePath)] as const
    }),
  )

  let totalBytes = 0
  for (const [index, asset] of manifest.assets.entries()) {
    const need = expected.get(asset.id)!
    if (!asset.role) throw new Error(`assets[${index}].role is required for page validation`)
    if (!asset.sectionIds?.length) {
      throw new Error(`assets[${index}].sectionIds must name every consuming page section`)
    }
    const declaredSections = new Set(asset.sectionIds)
    if (
      declaredSections.size !== asset.sectionIds.length ||
      !sameSet(declaredSections, need.sectionIds)
    ) {
      throw new Error(
        `assets[${index}].sectionIds must exactly match ${[...need.sectionIds].sort().join(', ')}`,
      )
    }
    if (need.kind === 'component') {
      if (asset.kind !== 'component' || asset.role !== 'component') {
        throw new Error(`component need ${asset.id} must use kind and role component`)
      }
    } else if (asset.kind === 'component' || asset.role === 'component') {
      throw new Error(`asset need ${asset.id} cannot use kind or role component`)
    }
    const requiredKind =
      asset.role === 'font' || asset.role === 'video' || asset.role === 'data'
        ? asset.role
        : undefined
    if (
      (requiredKind && asset.kind !== requiredKind) ||
      (RASTER_VISUAL_ROLES.has(asset.role) && !['image', 'illustration'].includes(asset.kind))
    ) {
      throw new Error(`asset ${asset.id} kind does not match role ${asset.role}`)
    }

    if (RASTER_VISUAL_ROLES.has(asset.role)) {
      if (!asset.aspectRatio || !asset.composition) {
        throw new Error(
          `visual asset ${asset.id} requires exact aspectRatio and composition fields`,
        )
      }
    }
    if (asset.source?.kind === 'generated' && GENERATED_FUNCTIONAL_ROLES.has(asset.role)) {
      throw new Error(`functional asset ${asset.id} cannot use a generated source`)
    }
    if (
      asset.status === 'existing' &&
      (RASTER_VISUAL_ROLES.has(asset.role) || asset.role === 'video' || asset.role === 'font') &&
      asset.source?.kind !== 'project' &&
      asset.source?.kind !== 'user'
    ) {
      throw new Error(
        `existing visual or font asset ${asset.id} must be a real project or supplied user file; download external assets with status ready, a destination and license`,
      )
    }

    if (workspaceRoot) {
      let localFile: string | undefined
      if (asset.source?.kind === 'project') {
        const reference = asset.source.reference
        if (/^(?:[a-z]:|[\\/])/i.test(reference) || reference.split(/[\\/]/).includes('..')) {
          throw new Error(`project asset ${asset.id} source must stay inside the workspace`)
        }
        const projectFile = containedWorkspaceFile(
          workspaceRoot,
          reference,
          `project asset ${asset.id} source`,
        )
        if (asset.status === 'existing') {
          localFile = projectFile
        }
      }
      if (asset.source?.kind === 'user') {
        const userFile = suppliedReferenceFiles.get(asset.source.reference)
        if (!userFile) {
          throw new Error(`user asset ${asset.id} source must use an attached user-reference-# ID`)
        }
        if (asset.status === 'existing') {
          if (!asset.destination) {
            throw new Error(
              `user asset ${asset.id} requires a workspace destination; copy the supplied file first`,
            )
          }
          localFile = containedWorkspaceFile(
            workspaceRoot,
            asset.destination,
            `asset ${asset.id} destination`,
          )
        }
      }
      if (asset.status === 'ready') {
        localFile = containedWorkspaceFile(
          workspaceRoot,
          asset.destination!,
          `asset ${asset.id} destination`,
        )
      }
      if (localFile) {
        const size = statSync(localFile).size
        totalBytes += size
        if (!size) throw new Error(`asset ${asset.id} file is empty`)
        if (size > 32_000_000 || totalBytes > 128_000_000)
          throw new Error('Design assets exceed the 32 MB per-file or 128 MB total limit')
        if (asset.source?.kind === 'user') {
          const original = suppliedReferenceFiles.get(asset.source.reference)!
          if (
            !readWorkspaceFile(original, 32_000_000).equals(
              readWorkspaceFile(localFile, 32_000_000),
            )
          ) {
            throw new Error(
              `user asset ${asset.id} destination must contain the supplied file unchanged`,
            )
          }
        }
      }
      if (localFile && isSvg(localFile) && !SVG_ROLES.has(asset.role)) {
        throw new Error(
          `asset ${asset.id} is SVG content but role ${asset.role} requires a real raster or video asset`,
        )
      }
      if (localFile && RASTER_VISUAL_ROLES.has(asset.role)) {
        validateRasterAsset(asset, localFile)
      }
      if (localFile && asset.role === 'font') validateFontAsset(asset, localFile)
      if (localFile && asset.role === 'data') {
        try {
          JSON.parse(readWorkspaceFile(localFile, 1_000_000).toString('utf8'))
        } catch {
          throw new Error(`data asset ${asset.id} must contain valid JSON within 1 MB`)
        }
      }
    }
  }
  return manifest
}

const UNRESOLVED_VISUAL_ASSETS =
  'meaningful visual assets remain unresolved; Build must fail instead of substituting SVG or generic filler: '

export function validateResolvedDesignAssets(manifest: AssetManifest): AssetManifest {
  const unresolved = manifest.assets
    .filter(
      (asset) =>
        asset.role !== undefined &&
        (RASTER_VISUAL_ROLES.has(asset.role) || asset.role === 'video') &&
        (asset.status === 'needed' ||
          (asset.status === 'existing' &&
            asset.source?.kind !== 'project' &&
            asset.source?.kind !== 'user')),
    )
    .map(({ id }) => id)
    .sort()
  if (unresolved.length) {
    throw new Error(`${UNRESOLVED_VISUAL_ASSETS}${unresolved.join(', ')}`)
  }
  return manifest
}

/** The asset IDs named by a `validateResolvedDesignAssets` diagnostic, or undefined for any other error. */
export function unresolvedDesignAssetIds(diagnostic: string): string[] | undefined {
  if (!diagnostic.startsWith(UNRESOLVED_VISUAL_ASSETS)) return undefined
  const ids = diagnostic.slice(UNRESOLVED_VISUAL_ASSETS.length).split(', ').filter(Boolean)
  return ids.length ? ids : undefined
}

/**
 * Whether a later acquisition pass resolved visual assets without opening new ones. Real photo
 * sourcing often lands a few files per pass; a pass that shrinks the open set is converging.
 */
export function isAssetAcquisitionProgress(previous: string | undefined, next: string): boolean {
  const before = previous === undefined ? undefined : unresolvedDesignAssetIds(previous)
  const after = unresolvedDesignAssetIds(next)
  if (!before || !after || after.length >= before.length) return false
  const open = new Set(before)
  return after.every((id) => open.has(id))
}

export function readAssetManifest(workspacePath: string): AssetManifest {
  return parseAssetManifest(
    relativizeAssetPaths(readDesignArtifact(workspacePath, 'assets.json'), workspacePath),
  )
}

/**
 * A raw manifest whose destinations and project sources that name a file inside the workspace by
 * its absolute path are rewritten to the workspace-relative path. A model often answers with the
 * absolute path of a file it saved in the project; that is the same file, so the flow rewrites it
 * rather than sending the agent back to edit the manifest. Paths outside the workspace are left
 * as they are, for the validation to reject.
 */
export function relativizeAssetPaths(value: unknown, workspacePath: string) {
  if (
    typeof value !== 'object' ||
    value === null ||
    !Array.isArray((value as { assets?: unknown }).assets)
  )
    return value
  // The workspace and a file in it may be named through a symlink or junction on either side:
  // macOS temp folders are /var/… for /private/var/…, and a project may sit behind a link.
  // A path the model names is only followed on this computer.
  const real = (file: string) => {
    try {
      return staysOnThisComputerSync(file, workspacePath) ? realpathSync(file) : undefined
    } catch {
      return undefined
    }
  }
  const realRoot = real(workspacePath)
  if (!realRoot) return value
  const roots = [...new Set([path.resolve(workspacePath), realRoot])]
  const inside = (file: unknown) => {
    if (typeof file !== 'string' || !/^(?:[a-z]:[\\/]|[\\/])/i.test(file)) return file
    const names = [...new Set([path.resolve(file), real(file) ?? path.resolve(file)])]
    for (const root of roots)
      for (const name of names) {
        const relative = path.relative(root, name)
        if (relative && !relative.startsWith('..') && !path.isAbsolute(relative))
          return relative.split(path.sep).join('/')
      }
    return file
  }
  const manifest = value as { assets: unknown[] }
  return {
    ...manifest,
    assets: manifest.assets.map((asset) => {
      if (typeof asset !== 'object' || asset === null) return asset
      const entry = asset as {
        destination?: unknown
        source?: { kind?: unknown; reference?: unknown }
      }
      return {
        ...entry,
        ...(entry.destination === undefined ? {} : { destination: inside(entry.destination) }),
        ...(entry.source?.kind === 'project'
          ? { source: { ...entry.source, reference: inside(entry.source.reference) } }
          : {}),
      }
    }),
  }
}

export function writeAssetManifest(workspacePath: string, value: unknown): AssetManifest {
  const manifest = parseAssetManifest(value)
  writeDesignArtifact(workspacePath, 'assets.json', manifest)
  return manifest
}

function optionalSource(value: unknown, field: string): DesignAsset['source'] {
  if (value === undefined) return undefined
  const source = record(value, field)
  const license = optionalString(source.license, `${field}.license`)
  const contentType = optionalString(source.contentType, `${field}.contentType`)
  const kind = member(source.kind, SOURCE_KINDS, `${field}.kind`)
  const reference = string(source.reference, `${field}.reference`)
  if (kind === 'external') {
    let url: URL
    try {
      url = new URL(reference)
    } catch {
      throw new Error(`${field}.reference must be an HTTP source page URL`)
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
      throw new Error(`${field}.reference must be an HTTP source page URL without credentials`)
    }
  }
  return {
    kind,
    reference,
    ...(license ? { license } : {}),
    ...(contentType ? { contentType } : {}),
  }
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value))
}

function expandFontDirectories(manifest: AssetManifest, workspaceRoot: string): AssetManifest {
  const ids = new Set(manifest.assets.map(({ id }) => id))
  const assets = manifest.assets.flatMap((asset) => {
    if (asset.kind !== 'font' || asset.role !== 'font' || asset.status === 'needed') return [asset]
    const relative =
      asset.destination ?? (asset.source?.kind === 'project' ? asset.source.reference : undefined)
    if (!relative) return [asset]
    const directory = containedWorkspaceFile(
      workspaceRoot,
      relative,
      `font asset ${asset.id}`,
      true,
    )
    if (!statSync(directory).isDirectory()) return [asset]
    const files = workspaceEntries(directory).filter(
      ({ file, relative }) => file && /\.(?:ttf|otf|woff2?)$/iu.test(relative),
    )
    if (!files.length) throw new Error(`font asset ${asset.id} directory contains no font files`)
    let suffix = 1
    return files.map((file, index) => {
      let id = asset.id
      if (index > 0) {
        do {
          id = `${asset.id}_file_${++suffix}`
        } while (ids.has(id))
        ids.add(id)
      }
      const destination = normalizeWorkspaceFile(path.join(relative, file.relative))!
      return {
        ...asset,
        id,
        destination,
        ...(asset.source?.kind === 'project'
          ? { source: { ...asset.source, reference: destination } }
          : {}),
      }
    })
  })
  return parseAssetManifest({ ...manifest, assets })
}

function isSvg(filePath: string): boolean {
  if (path.extname(filePath).toLowerCase() === '.svg') return true
  const header = readWorkspaceFile(filePath, 32_000_000)
    .subarray(0, 1024)
    .toString('utf8')
    .trimStart()
    .toLowerCase()
  return header.startsWith('<') && header.includes('<svg')
}

function validateFontAsset(asset: DesignAsset, filePath: string): void {
  const bytes = readWorkspaceFile(filePath, 32_000_000)
  const signature = bytes.toString('latin1', 0, 4)
  const formats = new Map([
    ['wOF2', { extension: '.woff2', minimum: 48, types: ['font/woff2', 'application/font-woff2'] }],
    [
      'wOFF',
      {
        extension: '.woff',
        minimum: 44,
        types: ['font/woff', 'application/font-woff', 'application/x-font-woff'],
      },
    ],
    [
      '\0\x01\0\0',
      {
        extension: '.ttf',
        minimum: 12,
        types: ['font/ttf', 'font/sfnt', 'application/x-font-ttf', 'application/x-font-truetype'],
      },
    ],
    [
      'true',
      {
        extension: '.ttf',
        minimum: 12,
        types: ['font/ttf', 'font/sfnt', 'application/x-font-ttf', 'application/x-font-truetype'],
      },
    ],
    [
      'OTTO',
      {
        extension: '.otf',
        minimum: 12,
        types: [
          'font/otf',
          'font/sfnt',
          'application/x-font-opentype',
          'application/vnd.ms-opentype',
        ],
      },
    ],
  ])
  const format = formats.get(signature)
  if (!format || bytes.length < format.minimum) {
    throw new Error(
      `font asset ${asset.id} must contain recognizable WOFF2, WOFF, TTF or OTF bytes`,
    )
  }
  if (path.extname(filePath).toLowerCase() !== format.extension) {
    throw new Error(
      `font asset ${asset.id} extension does not match its ${format.extension} content`,
    )
  }
  if ((signature === 'wOF2' || signature === 'wOFF') && bytes.readUInt32BE(8) !== bytes.length) {
    throw new Error(`font asset ${asset.id} has an invalid font file length`)
  }
  const contentType = asset.source?.contentType?.split(';', 1)[0]?.trim().toLowerCase()
  if (
    contentType &&
    contentType !== 'application/octet-stream' &&
    !format.types.includes(contentType)
  ) {
    throw new Error(
      `font asset ${asset.id} content type ${contentType} does not match its font bytes`,
    )
  }
}

function validateRasterAsset(asset: DesignAsset, filePath: string): void {
  const metadata = readRasterMetadata(filePath)
  const extensionFormat = new Map([
    ['.png', 'png'],
    ['.jpg', 'jpeg'],
    ['.jpeg', 'jpeg'],
    ['.webp', 'webp'],
    ['.gif', 'gif'],
  ]).get(path.extname(filePath).toLowerCase())
  if (extensionFormat && extensionFormat !== metadata.format) {
    throw new Error(
      `visual asset ${asset.id} extension does not match its ${metadata.format} file content`,
    )
  }

  const [declaredWidth, declaredHeight] = asset.aspectRatio!.split(':').map(Number)
  const declaredRatio = declaredWidth! / declaredHeight!
  const actualRatio = metadata.width / metadata.height
  if (Math.abs(actualRatio / declaredRatio - 1) > 0.02) {
    throw new Error(
      `visual asset ${asset.id} is ${metadata.width}:${metadata.height}, not declared ${asset.aspectRatio}`,
    )
  }

  const pixels = metadata.width * metadata.height
  const longEdge = Math.max(metadata.width, metadata.height)
  const shortEdge = Math.min(metadata.width, metadata.height)
  if (pixels < 160_000 || shortEdge < 180) {
    throw new Error(
      `visual asset ${asset.id} is too small for production use (${metadata.width}x${metadata.height})`,
    )
  }
  if (
    asset.source &&
    PRODUCTION_RASTER_SOURCES.has(asset.source.kind) &&
    (pixels < 700_000 || longEdge < 960 || shortEdge < 360)
  ) {
    throw new Error(
      `generated or external visual asset ${asset.id} must be at least 960px on its long edge, 360px on its short edge, and 0.7 megapixels`,
    )
  }
}
