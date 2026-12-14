import worldJson from './world-acquisition-v1.json' with { type: 'json' }
import type { WorldAcquisitionSnapshot } from '../domain/item-acquisition.ts'

const world = worldJson as WorldAcquisitionSnapshot

// Keep the original source identity for evidence joins. This projection is sufficient
// for offers, mastery rewards and loans, never for a complete list of acquisition routes
export default {
  ...world,
  entries: world.entries.filter(entry => entry.kind === 'craft' || (entry.kind === 'reward' && entry.family === 'equipment')),
}
