import { mergeConfig } from 'vitest/config'
import { packageTests } from '../../tools/vitest/package-tests.js'
import viteConfig from './vite.config.ts'

export default mergeConfig(viteConfig, packageTests(import.meta.url))
