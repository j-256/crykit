import { createContext } from 'react'
import type { DefinitionLibraryValue } from './definitions'

// Only import types from the provider so a definition refresh cannot replace
// the context and remount the entire workspace below it
export const DefinitionLibraryContext = createContext<DefinitionLibraryValue | undefined>(undefined)
