# Reconciliation source audit

The original checkout was clean at f92a409dd2906392ab522d56d18e28dfbba9093e, matching origin/reconcile/production-2026-12-21 and the clean production reference. Branch codex/production-development-reconciliation was created at that commit. The recovery reference and the first parent of stash 8d7ba232238901fab89c658bffc2b3e7ec52b3ac both point to 05b900b81e7ca809f950ed082bef6176489e2ae1.

The stash includes 106 changed tracked paths and 187 paths in the untracked parent. All 293 appear in recovery, with matching content where inspected. The review compared the stash and recovery to the authoritative production commit, with the original stash parent used to distinguish development deltas from older unchanged code. The [file matrix](RECONCILIATION_FILE_MATRIX.md) gives the per-path disposition. The untracked review workbook was left unread.

Production commits reviewed include 9bd4484 (catalogue and Customer), 9c7f947 (restricted CAPI), 3fca6a9 (cookie UI), d2f76b4 (stable event ID configuration), and f92a409 (hosting baseline). Recovery was used as a read-only source, without applying the stash or updating its Git metadata.
