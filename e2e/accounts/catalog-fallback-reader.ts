import { getSodium } from '../../src/account/crypto/sodium'
import { BUNDLED_CATALOGS } from '../../src/catalog/bundled'
import { readWorkspaceBackup } from '../../src/interchange/workspace-backup'
import { capturedBackupEvidence } from '../../src/interchange/workspace-backup-evidence'
import { hashBlob, memoryBlob } from '../../src/workspace/blobs'
import { compactCatalogWritersEnabled } from '../../src/workspace/catalog-writer-capability'
import { managedComparisonWritesEnabled } from '../../src/workspace/managed-copy-comparisons'
import { disposeWorkspaceSnapshot, snapshotMetadata } from '../../src/workspace/snapshot'

await getSodium()
Object.assign(window, {
  catalogReader: {
    packaged: BUNDLED_CATALOGS.map(({ id, revisionId, checksum }) => ({ id, revisionId, checksum })),
    gates: { catalog: compactCatalogWritersEnabled(), comparison: managedComparisonWritesEnabled() },
    async restore(bytes: readonly number[]) {
      const snapshot = await readWorkspaceBackup(memoryBlob(new Uint8Array(bytes)).open())
      try {
        const evidence = capturedBackupEvidence(snapshot)
        return {
          version: snapshot.version,
          stored: snapshotMetadata(snapshot).state.planner.catalogs,
          currentCatalogs: snapshot.state.planner.catalogs.map(({ id, revisionId, checksum }) => ({ id, revisionId, checksum })),
          members: snapshot.version !== 1 ? snapshot.historicalEvidence?.snapshots : [],
          metadata: await Promise.all([...evidence.historical].map(async ([id, content]) => ({ id, digest: await hashBlob(content) }))),
          native: await Promise.all(evidence.blobs.map(async body => ({ ref: body.ref, digest: await hashBlob(body.content) }))),
          catalogs: await Promise.all((evidence.catalogBodies ?? []).map(async body => ({ ref: body.ref, digest: await hashBlob(body.content) }))),
        }
      } finally { await disposeWorkspaceSnapshot(snapshot) }
    },
  },
})
