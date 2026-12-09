# Private sync object budgets

CryKit reserves private sync R2 operations and body bytes in D1 before starting object work. Every customer transfer must fit the remaining service and account allowances for both its UTC day and its UTC calendar month. Device changes and sessions share the account's allowance. Accounts share the service allowance. Published revisions and recovery points from earlier versions use the same paths and receive the same protection.

| Scope | Operations/day | Operations/month | Bytes/day | Bytes/month |
| --- | ---: | ---: | ---: | ---: |
| Account | 20,000 | 150,000 | 2 GiB | 16 GiB |
| Service | 75,000 | 750,000 | 8 GiB | 80 GiB |

A fresh ciphertext chunk reserves four operations for its seed write, seed verification, payload write and payload verification. Its body allowance is twice the ciphertext length plus 64 bytes. A ready upload replay reserves one verification read. Each upload batch member reserves against its own generation state, so a partial batch can resume. Each ordinary revision or sealed recovery chunk read reserves one operation and its declared ciphertext size. A revision window reserves all its selected ready parts together before reading any of them. Metadata-only windows use no object allowance. Customer-triggered physical cleanup reserves the marker writes and verification reads. Independent maintenance, deletion, service backups and restores have their own operating costs and do not consume these customer allowances.

A failed, partial or repeated attempt retains the amount reserved for that attempt. The byte count covers R2 bodies in both directions, including verification reads. HTTP headers, JSON/base64 expansion, provider-internal work, and service maintenance fall outside this meter. The service operations ceiling counts both reads and writes together. Other Cloudflare applications and service jobs can consume the same provider allowances. See [account capacity and deployment limits](accounts-capacity.md#d1-worker-and-r2).

## What private upload validation establishes

CryKit validates mod imports in the browser before encryption. The sync service checks account ownership, the revision descriptor, chunk lengths and ciphertext digests. A client-supplied file type or manifest is a claim about the plaintext. A plaintext file hash could reveal which accounts store a known file. Private sync therefore accepts the possibility that an account stores unrelated encrypted bytes within its allowance.

A large mod library is a supported workload. Account and shared capacity limits protect space for other players, and transfer budgets bound repeated work even while space is available. Private uploads stay behind authenticated sync. Public Build and Team links publish a separate, schema-validated snapshot. Any future feature that distributes mod packages publicly should validate the exact bytes it serves. See [hosted sharing and privacy](share-links.md#hosted-sharing-and-privacy).

## Sizing and recovery

An end-to-end local fixture published its initial account workspace and a 64 MiB synthetic Crystal Edit original with compression disabled. It consumed approximately 490 object operations and 128 MiB of object body allowance. Reproduce with `npm run build:account-tests`, then `CRYKIT_STORAGE_MEASUREMENTS=1 npx vitest run --project persistence-service src/persistence/sync-integration-originals.test.ts -t 'measures starter storage' --silent=false`. The fixture prints the service counter totals from its isolated database.

A maximum-size 512 MiB document for a larger established account spans 128 chunks. A fresh upload followed by a full download reserves 640 operations and about 1.5 GiB, including encryption and seed overhead. The account defaults also accommodate uploading and downloading a 128 MiB recovery point in isolation. This sizing covers those journeys individually. Larger libraries, many tiny documents, repeated imports and concurrent devices can reach a window limit. Existing ciphertext stays readable as allowance becomes available. Pending uploads keep their normal expiry and retry behavior.

A refused account claim returns `RATE_LIMITED`. A refused service claim returns `SERVICE_PAUSED`. The retry interval covers the longest blocking window. A single operation larger than the configured ceiling requires a policy adjustment or a smaller supported transfer. Metadata-only operations retain their independent admission rules. The Worker emits a bounded diagnostic when a counter crosses 80% or prevents a transfer. The event identifies the scope, metric, limit and observed reservation count. Customer identifiers and object keys stay out of diagnostics.

## Configuration

The optional Worker text variable `CLOUD_OBJECT_BUDGETS` accepts a JSON object of positive safe integers. Each key overrides one default. Use `accountDailyOperations`, `accountMonthlyOperations`, `serviceDailyOperations` or `serviceMonthlyOperations` for operation counts. Use `accountDailyBytes`, `accountMonthlyBytes`, `serviceDailyBytes` or `serviceMonthlyBytes` for raw bytes. Invalid policy prevents object work. Changes apply to the amount already spent in each window. Raising a limit restores only the added headroom. Lowering it below existing usage blocks additional work until a later increase or window reset.

These counters belong to the serving database's operational rate-limit state. A restore into a fresh database starts with fresh counters. Before opening a replacement database, review the retired context's consumption and configure the remaining service headroom for any overlapping UTC windows. Rotating the session secret changes account counter keys. The service counters use fixed keys and continue to enforce their remaining allowance in the same database.
