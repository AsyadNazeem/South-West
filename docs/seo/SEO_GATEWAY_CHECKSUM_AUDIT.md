> Historical recovery evidence. For current production configuration and acceptance, see the reconciliation reports.

# Phase 2 gateway checksum audit

| Failing test | Protected object and old SHA-256 | Proven history and resolution |
|---|---|---|
| test_cpanel_error_document_handler_preserved, test_cpanel_error_document_preserved, test_handler_preserved_exactly, test_production_style_comment, test_single_handler_block, test_test_application_protected, test_valid_merge | Candidate Apache rules, 671b2b44e5eb37e54620bf14f956056cf0a00624f03bcbe949d5354919a62fd6 | Exact rules from ecf3116 predate combo and Meta releases. The Phase 1 candidate was e8ca7da4602158660db3170537f6a1a4175dd2a09d3b0b2d110b10f7fadf4737. The final reviewed candidate is 5c823f1d92c1f8839c6ab3229b5102c3ae33564fc81e9abf98b3a53fa98b790e |
| test_current_deployed_configuration | Live rule prefix and candidate, previous allowlist | Recorded releases 1acff57 and 8abb316 contain 5f46031a90997e88358603e6e07ee705e55f1a2493ae7e7a5b4db14e2f90de7b. Added the exact recorded prefix while retaining previously trusted entries |
| test_full_build_inventory | Product gateway, 62b6bd8edeed26c9b6ded799d51b90b21e8ec1214f01287a0eea91cf4b91fe38 | ec0cda3 introduced variants. ecf3116 changed only the resolver API origin, yielding 60d3e6ab0d9d7600ef7348c272f3d0c7b1ff2cd4e0976d08018b08a683f00149. Both recorded release refs carry it. Build and scheduled refresh now require those bytes |

The rules preserve the approved conditional combo noindex configuration using SetEnvIf and conditional headers. The redundant expression was removed. The landing gateway has a pinned transition from fc6b94e33fab7a3e67e874b90faa7bcaa417ba7a446e9103eef7077226467019 to 8bd4ec5984445b7fdbfd1e383af7de9d582d7058109cb885f1755be2dfe837bc. Existing unknown-file and symlink rejection remains active. A previously masked HTML parser bug caused an additional error after repairing the outdated pin and was corrected.

Evidence came from Git blob bytes, historical diffs and isolated Apache/PHP results. All 42 hosting/inventory tests passed. Actual deployed bytes remain subject to the [read-only host preflight](SEO_LITESPEED_REHEARSAL.md).
