const fs = require('node:fs')
const path = require('node:path')
const plist = require('@expo/plist').default
const { withEntitlementsPlist, withInfoPlist, withXcodeProject } = require('expo/config-plugins')

const name = 'SyntaxAlerts'
const group = (bundle) => '$(AppIdentifierPrefix)' + bundle + '.alerts'

function configure(project, root, config) {
  const bundle = config.ios.bundleIdentifier
  const destination = path.join(root, name)
  fs.mkdirSync(destination, { recursive: true })
  fs.writeFileSync(
    path.join(destination, name + '.entitlements'),
    plist.build({
      'keychain-access-groups': [group(bundle)],
    }),
  )
  fs.writeFileSync(
    path.join(destination, name + '-Info.plist'),
    plist.build({
      CFBundleDisplayName: 'Syntax Alerts',
      CFBundleExecutable: '$(EXECUTABLE_NAME)',
      CFBundleIdentifier: '$(PRODUCT_BUNDLE_IDENTIFIER)',
      CFBundleName: '$(PRODUCT_NAME)',
      CFBundlePackageType: 'XPC!',
      CFBundleShortVersionString: config.version,
      CFBundleVersion: config.ios.buildNumber || '1',
      SyntaxPushGroup: group(bundle),
      NSExtension: {
        NSExtensionPointIdentifier: 'com.apple.usernotifications.service',
        NSExtensionPrincipalClass: '$(PRODUCT_MODULE_NAME).NotificationService',
      },
    }),
  )
  const objects = project.hash.project.objects
  const host = project.getFirstTarget().firstTarget
  const configurations = (target) =>
    objects.XCConfigurationList[target.buildConfigurationList].buildConfigurations.map(
      ({ value }) => objects.XCBuildConfiguration[value],
    )
  for (const entry of configurations(host)) {
    const debug = entry.name === 'Debug'
    entry.buildSettings.SYNTAX_APS = debug ? 'development' : 'production'
    entry.buildSettings.SYNTAX_ENVIRONMENT = debug ? 'sandbox' : 'production'
  }
  let target = Object.values(objects.PBXNativeTarget).find(
    (t) => t.name?.replaceAll('"', '') === name,
  )
  if (!target) {
    // xcode's dependency helper expects both sections even in a single-target app.
    objects.PBXTargetDependency ??= {}
    objects.PBXContainerItemProxy ??= {}
    const created = project.addTarget(name, 'app_extension', name, bundle + '.alerts')
    target = created.pbxNativeTarget
    // Put the embed phase before the scripts that read the assembled app.
    const embed = host.buildPhases.pop()
    host.buildPhases.splice(0, 0, embed)
    const source = '../modules/tastecode-ui/ios/Push.swift'
    const { buildPhase } = project.addBuildPhase(
      [source],
      'PBXSourcesBuildPhase',
      'Sources',
      created.uuid,
    )
    const reference = objects.PBXBuildFile[buildPhase.files[0].value].fileRef
    for (const id of [reference, target.productReference]) {
      const file = objects.PBXFileReference[id]
      for (const field of Object.keys(file)) if (file[field] === undefined) delete file[field]
    }
    objects.PBXFileReference[reference].sourceTree = 'SOURCE_ROOT'
    const main = objects.PBXGroup[project.getFirstProject().firstProject.mainGroup]
    main.children.push({ value: reference, comment: 'Push.swift' })
  }
  for (const entry of configurations(target)) {
    Object.assign(entry.buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      SWIFT_VERSION: '5.0',
      SWIFT_ACTIVE_COMPILATION_CONDITIONS: '"$(inherited) SYNTAX_EXTENSION"',
      CODE_SIGN_ENTITLEMENTS: name + '/' + name + '.entitlements',
      PRODUCT_BUNDLE_IDENTIFIER: bundle + '.alerts',
      IPHONEOS_DEPLOYMENT_TARGET: '26.0',
      TARGETED_DEVICE_FAMILY: '"1,2"',
      DEVELOPMENT_TEAM: config.ios.appleTeamId,
    })
  }
  return project
}

module.exports = function withAlerts(config) {
  const bundle = config.ios.bundleIdentifier
  withEntitlementsPlist(config, (mod) => {
    const entitlements = mod.modResults
    entitlements['aps-environment'] = '$(SYNTAX_APS)'
    // Keep the original default Keychain group first so existing link keys remain accessible.
    entitlements['keychain-access-groups'] = [
      ...new Set([
        ...(entitlements['keychain-access-groups'] || ['$(AppIdentifierPrefix)' + bundle]),
        group(bundle),
      ]),
    ]
    return mod
  })
  withInfoPlist(config, (mod) => {
    const info = mod.modResults
    info.UIBackgroundModes = [
      ...new Set([...(info.UIBackgroundModes || []), 'remote-notification']),
    ]
    info.SyntaxPushGroup = group(bundle)
    info.SyntaxPushEnvironment = '$(SYNTAX_ENVIRONMENT)'
    return mod
  })
  return withXcodeProject(config, (mod) => {
    configure(mod.modResults, mod.modRequest.platformProjectRoot, mod)
    return mod
  })
}
module.exports.configure = configure
