# Customer SEO compatibility with the restored Backend

The operator observed HTTP 200 with four homepage combos on the original production service, HTTP 200 with zero after the SEO Backend install, and four again after restoring the original. The sole service change added `show_on_homepage: true` to the existing visibility query when `placement=homepage` selected the featured listing. It excluded otherwise eligible offers before hydration. The production flag values were not independently inspected. The disposable regression clears all flags and verifies that the original API preserves the response, alongside existing visibility and stock assertions.

The SEO frontend does not need this Backend change. It requests the existing endpoint and consumes its `data` array. Combo detail and visibility, availability and price calculation keep their original implementation. The Customer PHP gateway relies on the existing detail contract. The restored Backend file has SHA-256 `9412e50a7ad98526f5a303715f1f9a9e73492d871aeeb9c2901f0f2ff4226346`. The withdrawn candidate had SHA-256 `f873dbd6d52dba4eca71a4b8a6d7d571ad56c92c8789b8fc1bc1421df5e4093c`.

## Resume the already prepared Customer release

Use the existing verified c00adeb job and its approved source path. The correction changes no Customer files, build inputs, seal format, activation code or rollback code. There is no reason to regenerate the approved 307-parent, 413-variant, 448-URL build or reseal a valid transaction. Before resuming, compare the exact corrected Git commit against c00adeb for the entire Customer source and check that the live Backend matches the restored hash and that the homepage behaves as the operator observed.

In the existing private deployment shell, set JOB to the prepared job, SOURCE to its original Customer source, LIVE to the live Customer document root and POINTER to the existing SEO source symlink. After fetching the corrected commit into the private repository, run:

~~~sh
git -C "$REPO" diff --exit-code c00adebcc118deed367728fc63d84fc24afb4f1f "$APPROVED_SHA" -- Frontend/Customer
test "$(readlink "$POINTER")" = "$(cat "$JOB/previous-source")"
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH="$SOURCE/tools" python3 - "$JOB" "$LIVE" <<'PYTHON'
from pathlib import Path
from customer_live_transaction import Release
import sys

job, live = map(Path, sys.argv[1:])
Release(job / "transaction", live, (job / "customer-seal").read_text().strip()).check(True)
print("Existing sealed Customer payload, backups and live before-images verified")
PYTHON
~~~

Recheck catalogue freshness, confirmed approvals, the prior source pointer and rollback readiness. If any verification fails, stop and review the drift before rebuilding or preparing a new transaction. The activation helper repeats its before-image checks under the existing locks. On approval, continue at the Customer activation block of the [deployment runbook](SEO_FINAL_DEPLOYMENT_RUNBOOK.md). Skip any Backend install or reload from the superseded instructions.
