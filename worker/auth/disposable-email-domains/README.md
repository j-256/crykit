# Disposable email domain data

CryKit uses the maintained `disposable_email_blocklist.conf` from the disposable-email-domains contributors. They dedicated the data to the public domain under CC0 1.0 Universal. The bundled JSON records the upstream revision and the SHA-256 of the original newline-delimited file in `sourceSha256`. The importer rejects malformed and duplicate entries before sorting domains in ASCII order. When sorting changes the file, `normalizedSha256` records the digest of the sorted, newline-terminated list for offline verification. [Upstream blocklist](https://github.com/disposable-email-domains/disposable-email-domains/blob/main/disposable_email_blocklist.conf) · [Upstream dedication](LICENSE.txt) · [CC0 legal code](https://creativecommons.org/publicdomain/zero/1.0/legalcode)

The Worker matches a new address's domain and its complete DNS suffixes against the bundled list. It makes the decision locally. Providers rotate domains, and a listed domain can change ownership, so the list can miss disposable addresses or reject a domain that has returned to ordinary use. The 10 Minute Mail tests include mailbox domains with the provider's mail exchanger, such as `jbsze.com` and `vtmpj.net`. [Provider description](https://10minutemail.com/disposable-email) · [Mailbox domain records](https://gatekeepr.io/disposable-email-data/10minutemail.com)

## Refresh

Review upstream changes to the list and its dedication. Set `LIST_REVISION` to the selected full upstream commit and run these commands from the repository root.

```sh
node worker/auth/disposable-email-domains/refresh.mjs "$LIST_REVISION"
node worker/auth/disposable-email-domains/refresh.mjs --check
node_modules/.bin/vitest run --project worker worker/auth/email-policy.test.ts
```

Review the added and removed domains before committing the new snapshot. The refresh command fetches the selected revision, checks the license and domain syntax, and replaces the records and their provenance together. Ordinary builds, tests, and account requests use the checked-in data.

## Daily maintenance

The [maintenance workflow](https://github.com/j-256/crykit/actions/workflows/disposable-domain-freshness.yml) runs daily and on manual dispatch from public `j-256/crykit` main. It resolves upstream main once and downloads both files at that commit. The pin stays in place when upstream only reorders domains or changes unrelated files. The pinned `--check` still verifies the original bytes and the sorted snapshot. No submitted address goes upstream.

With the updater enabled, a routine change opens a PR containing only the generated snapshot. GitHub runs the normal PR checks, including the Worker email policy tests. Successful completion of Verify and deploy wakes the updater on trusted main. It regenerates the snapshot, checks the App identity, exact parent, complete Git tree, and successful GitHub Actions `release-ready` check, then requests a protected rebase merge pinned to the verified head. The normal main workflow handles deployment. Keep the strict up-to-date rule, required check, and PR requirement in place. The App needs no bypass and GitHub auto-merge can stay off.

The proposal branch encodes the base and generated tree. Reruns reuse the same proposal. A changed base or snapshot replaces an intact, superseded PR without a force push. Failed CI leaves the PR open. Mark it draft to pause it. Closing a proposal prevents automatic reopening for that base and tree. Review unexpected branch changes, duplicate PRs, and interrupted runs in the job log before retrying. The next scheduled run can finish a missed completion event.

### Enable or disable updates

1. Use a private [GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) with webhooks disabled. Grant repository Contents and Pull requests read/write, Checks read, and the required Metadata read. Include `j-256/crykit` in the installation. The workflow requests a token limited to CryKit. For a shared App, treat the signing key as having access to every installed repository. Keep it out of PR jobs and review changes to workflows with access to the environment.
2. Create the `disposable-domains` Actions environment. Restrict deployment branches to the exact branch `main` and allow no tags. Store the App private key in that environment's `DISPOSABLE_DOMAINS_PRIVATE_KEY` secret.
3. Set the repository Actions variable `DISPOSABLE_DOMAINS_CLIENT_ID` to the App client ID last. Dispatch the workflow from main and inspect the upstream comparison and result. The [App token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow) lets PR verification and deployment start automatically.
4. To return to read-only checks, remove the repository variable. Cancel any running updater. Suspending a shared installation affects every consumer. Review any pending proposal before reactivation.

### Manual review and recovery

When the App is disabled, drift fails the daily check. Run `node worker/auth/disposable-email-domains/refresh.mjs --check-latest` to reproduce it. Retry unavailable sources. A changed dedication requires licensing review. Investigate malformed data upstream.

The updater stops before proposing changes that newly block a protected provider or a parent of one, or when additions and removals together exceed 2% of the bundled domains or 250 entries, whichever is smaller. Inspect the comparison in the log and follow the manual refresh procedure above for an acceptable change. The provider checks cover selected common mail services, private relays, and the bundled Fastmail domains. They cannot identify every legitimate mailbox provider. If a published update causes false positives, disable writes, revert the snapshot through a reviewed PR, and resolve the upstream listing before resuming.
