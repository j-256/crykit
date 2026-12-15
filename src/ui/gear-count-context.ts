import { createContext } from 'react'
import type { gearCountList } from './gear-counts'

export type GearCountList = ReturnType<typeof gearCountList>

// The same address can refer to different filters or a temporary adoption
// review. Only the open workspace supplies the list for that visit
export const GearCountContext = createContext<((list: GearCountList) => void) | undefined>(undefined)
