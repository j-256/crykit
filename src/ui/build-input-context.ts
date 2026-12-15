import { createContext } from 'react'
import type { BuildInputController, BuildInputView } from '../workspace/build-input-controller'

interface BuildInputContextValue {
  readonly controller: BuildInputController
  readonly view: BuildInputView
  readonly pending: boolean
  readonly isAttached: () => boolean
}

// The session retains the draft, but local search, gear and focus state live
// inside the form. Keep this provider identity stable across module refreshes
export const BuildInputContext = createContext<BuildInputContextValue | undefined>(undefined)
