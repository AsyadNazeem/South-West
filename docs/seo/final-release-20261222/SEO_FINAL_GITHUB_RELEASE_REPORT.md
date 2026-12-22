# GitHub source release evidence

Branch `release/seo-phase3-20261222`. The approved direct parent is `d477e650a8c6881916c538950150171941237ce8`. The pinned release hash and remote verification are returned with the release. Use an operator-approved hash from that handoff. No source archive upload or main merge is needed.

~~~sh
git rev-parse HEAD
git show -s --format=%P HEAD
git ls-remote --heads origin refs/heads/release/seo-phase3-20261222
~~~
