# Controlled live hosting decision

The operator opted for controlled live production validation instead of a separate private LiteSpeed rehearsal. The private rehearsal is optional and its absence does not block release preparation. It was not performed.

Residual risks include LiteSpeed rewrite termination, cPanel PHP handler behaviour, HTTPS/proxy propagation, cache and headers, and ErrorDocument routing. Local fixture results do not settle those cases. Require a fresh live checksum merge, verified backups and rollback, explicit approval, and a staffed activation window. Use the [controlled live matrix](SEO_FINAL_LIVE_VERIFICATION.md) and [immediate rollback procedures](SEO_FINAL_ROLLBACK_RUNBOOK.md).
