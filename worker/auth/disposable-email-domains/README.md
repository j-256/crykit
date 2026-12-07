# Disposable email domain data

CryKit uses the maintained `disposable_email_blocklist.conf` from the disposable-email-domains contributors. They dedicated the data to the public domain under CC0 1.0 Universal. The bundled JSON records the upstream revision and the SHA-256 of the original newline-delimited file. [Upstream blocklist](https://github.com/disposable-email-domains/disposable-email-domains/blob/main/disposable_email_blocklist.conf) · [Upstream dedication](LICENSE.txt) · [CC0 legal code](https://creativecommons.org/publicdomain/zero/1.0/legalcode)

The Worker matches a new address's domain and its complete DNS suffixes against the bundled list. It makes the decision locally. Providers rotate domains, and a listed domain can change ownership, so the list can miss disposable addresses or reject a domain that has returned to ordinary use. The 10 Minute Mail tests include mailbox domains with the provider's mail exchanger, such as `jbsze.com` and `vtmpj.net`. [Provider description](https://10minutemail.com/disposable-email) · [Mailbox domain records](https://gatekeepr.io/disposable-email-data/10minutemail.com)

## Refresh

Review upstream changes to the list and its dedication. Set `LIST_REVISION` to the selected full upstream commit and run these commands from the repository root.

```sh
node worker/auth/disposable-email-domains/refresh.mjs "$LIST_REVISION"
node worker/auth/disposable-email-domains/refresh.mjs --check
node_modules/.bin/vitest run --project worker worker/auth/email-policy.test.ts
```

Review the added and removed domains before committing the new snapshot. The refresh command fetches the selected revision, checks the license and domain syntax, and replaces the records and their provenance together. Ordinary builds, tests, and account requests use the checked-in data.

### Daily freshness check

A separate read-only GitHub Actions job checks once a day on public `main` and supports manual runs. It resolves the public upstream `main` to a commit, downloads the blocklist and dedication at that same revision, and compares them with the bundle. Unrelated upstream commits pass. Each request uses a fixed public source and carries no submitted email address. [Freshness workflow](https://github.com/j-256/crykit/actions/workflows/disposable-domain-freshness.yml)

Run `node worker/auth/disposable-email-domains/refresh.mjs --check-latest` to reproduce a failure. If the source is unavailable, retry the check. If the data changed, open the comparison link in the job log, review the changes, and use the printed full revision in the refresh procedure above. A change to the dedication requires a separate licensing review. The job leaves the bundled snapshot in place until a maintainer reviews and publishes an update.
