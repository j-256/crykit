import { defineConfig } from 'vite'
import { worker } from './scripts/vite-worker.ts'
import { offlinePlugin } from './scripts/offline-plugin.ts'
import { SHARED_VANILLA_CATALOG_WRITES } from './src/catalog/shared-vanilla-archive.ts'

const sharedVanillaOverride = process.env.CRYKIT_SHARED_VANILLA_CATALOG_WRITES

// Local fixture assets are emitted separately and are never part of build:assets or deployment
export default defineConfig({
  define: {
    __CRYKIT_COMPRESS_MOD_ORIGINALS__: process.env.VITE_CRYKIT_COMPRESS_MOD_ORIGINALS === '1',
    __CRYKIT_COMPACT_CATALOG_QUALIFICATION__: process.env.CRYKIT_COMPACT_CATALOG_QUALIFICATION === '1',
    __CRYKIT_MANAGED_COMPARISON_QUALIFICATION__: process.env.CRYKIT_MANAGED_COMPARISON_QUALIFICATION === '1',
    __CRYKIT_SHARED_VANILLA_CATALOG_WRITES__: sharedVanillaOverride === undefined ? SHARED_VANILLA_CATALOG_WRITES : sharedVanillaOverride === '1',
  },
  root: 'worker/testing', base: '/__accounts-proof/', publicDir: false,
  worker,
  build: { outDir: '../../.account-tests/browser', emptyOutDir: true, target: 'es2022', rollupOptions: { input: { proof: 'worker/testing/crypto-proof.html', accountUi: 'worker/testing/account-ui.html', workspace: 'worker/testing/account-workspace.html', localSave: 'worker/testing/local-save-performance.html' } } },
  // Account journeys install the same essential shell as players; explicit offline journeys verify the optional assets
  plugins: [offlinePlugin({ publicAssets: [], indexSource: 'crypto-proof.html' })],
})
