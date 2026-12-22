# Reconciliation security review

The integration is local and uncommitted. No secrets, private uploads, complete environments, generated sitemap snapshots, CSV feeds, logs or compiled outputs were included. Private combo uploads remain ignored. Existing migration files and catalogue media paths are outside the change.

The five recovered diagnostics were reviewed. The image audit assumed a fixed production URL and opened database-backed paths. The diagnosis and preview scripts read whatever database happened to be configured on localhost, which is insufficient isolation. The old image preparation script could write results and the endpoint script bound an HTTP service. These implementations were excluded. A new offline CSV diagnostic preserves useful aggregate signals without opening URLs, connecting to databases, displaying product records or mutating local or remote catalogue files. Existing approved workers remain unchanged.
