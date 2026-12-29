/// <reference types="node" />
import { test, expect } from 'vitest'
import { existsSync, mkdtempSync, copyFileSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
const load = createRequire(import.meta.url)
const xcode = load('xcode')
const plugin = load('../../plugins/with-alerts.js')
const app = load('../../app.json')

test.skipIf(!existsSync(path.resolve('ios/Syntax.xcodeproj/project.pbxproj')))(
  'prebuild embeds one extension even after the project is reopened',
  () => {
    const root = mkdtempSync(path.join(tmpdir(), 'syntax-extension-'))
    try {
      const file = path.join(root, 'project.pbxproj')
      copyFileSync(path.resolve('ios/Syntax.xcodeproj/project.pbxproj'), file)
      for (let i = 0; i < 2; i++) {
        const project = xcode.project(file).parseSync()
        plugin.configure(project, root, app.expo)
        writeFileSync(file, project.writeSync())
      }
      const project = xcode.project(file).parseSync()
      const o = project.hash.project.objects as Record<string, any>
      const targets = (
        Object.values(o.PBXNativeTarget) as { name: string; productReference: string }[]
      ).filter((t: any) => t.name?.includes('SyntaxAlerts'))
      expect(targets).toHaveLength(1)
      const configs =
        o.XCConfigurationList[(targets[0] as any).buildConfigurationList].buildConfigurations
      for (const { value } of configs) {
        expect(o.XCBuildConfiguration[value].buildSettings.TARGETED_DEVICE_FAMILY).toBe('"1,2"')
      }
      const host = project.getFirstTarget().firstTarget
      expect(
        host.dependencies.some(
          (d: any) =>
            o.PBXTargetDependency[d.value].target ===
            Object.keys(o.PBXNativeTarget).find((k) => o.PBXNativeTarget[k] === targets[0]),
        ),
      ).toBe(true)
      const embed = host.buildPhases
        .map((p: any) => o.PBXCopyFilesBuildPhase[p.value])
        .filter(Boolean)
      expect(
        embed
          .flatMap((p: any) => p.files)
          .filter((f: any) => o.PBXBuildFile[f.value].fileRef === targets[0]!.productReference),
      ).toHaveLength(1)
      expect(readFileSync(file, 'utf8')).toContain('../modules/tastecode-ui/ios/Push.swift')
      expect(
        readFileSync(path.join(root, 'SyntaxAlerts', 'SyntaxAlerts.entitlements'), 'utf8'),
      ).toContain(app.expo.ios.bundleIdentifier + '.alerts')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
)

test('host keeps the link Keychain and background fetch when alerts are installed twice', async () => {
  const config = plugin(structuredClone(app.expo))
  const apply = async (modName: string, modResults: Record<string, unknown>) =>
    (
      await config.mods.ios[modName]({
        ...config,
        modRequest: { platform: 'ios', modName },
        modResults,
      })
    ).modResults
  const info = await apply('infoPlist', await apply('infoPlist', { UIBackgroundModes: ['fetch'] }))
  const entitlements = await apply('entitlements', await apply('entitlements', {}))
  expect(info.UIBackgroundModes).toEqual(['fetch', 'remote-notification'])
  expect(entitlements['keychain-access-groups']).toEqual([
    '$(AppIdentifierPrefix)' + app.expo.ios.bundleIdentifier,
    info.SyntaxPushGroup,
  ])
  expect(entitlements['aps-environment']).toBe('$(SYNTAX_APS)')
})
