import { inject } from 'vitest'

// A run from the repository root starts its workers there; tests expect their package folder.
process.chdir(inject('packageRoot'))
