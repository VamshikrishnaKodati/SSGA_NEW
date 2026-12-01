# Continuation plan - 26 November 2026

## Completed

Preserved the existing application and all earlier uncommitted work. Statement identity, synthetic PDF fixtures, import audit/Boolean role repairs and employee own-statement access remain in place. The schema-only runner uses a real `ssga_app` connection and synthetic 6-Wing/50-Division/50-employee records. Migration 55 fixes the demonstrated import-review scope exposure on disposable copies only.

The CSRF/logout/Auto-map milestone is complete: session-backed CSRF across JSON/multipart/login/role-selection requests, token rotation, actual server/UI logout, and Auto-map of an unsaved selected type. Both sign-out UI callers were updated; failed logout preserves the session UI and reports the error. Auto-map hints are validated, retain old behavior when omitted, and never save mapping or widen upload access.

That milestone verified 110 backend tests, 54 frontend tests, 2 cleanup-guard tests, 5 real browser tests plus persisted audit/child-scope/identity-cleanup assertions; backend package and frontend build/lint pass. The UI flow uses Auto-map, separate import approval/finalization and employee PDF download; payroll races are API-assisted. Source application database unchanged; no new dependency/skill installation, deploy, push or external notification. Credentials are entered through secure prompts or supplied in environment variables. See [status](project-status.md) and [runbook](integration-testing.md).

The deterministic clean-database bootstrap milestone is complete. `database/bootstrap-manifest.txt` records the reviewed migration order and every excluded reset/demo/shared-data script; `database/seed_reference_identity.sql` supplies the roles and permissions required by migrations 41/48/49. Clean mode applies both to an empty generated database, clears the reference rows with the guarded reset and runs the same fixtures and assertions as clone mode. The clean and clone paths each pass all 5 real browser tests plus the persisted audit/child-scope/identity checks, and 5 Python tests pass. Two defects found by clean parity were fixed: migration 56 now enforces contract v3, and import progress rows join the import transaction instead of deadlocking on the uncommitted `import_jobs` foreign key. `--clean` is opt-in; clone remains the default.

## Next milestone: import integrity

1. Extend import coverage to concurrent jobs, mixed invalid rows, mid-commit rollback and retries, and approval bound to exact staged content/version. Fix demonstrated root causes without inventing create/update/partial-success policy. Keep quick fixtures separate from a future 4,000-employee measurement.
2. Cover standalone staging scope, report/search/export totals and protected job results; exercise statement reissue/immutability/transfer history and remaining role combinations. Review which scenarios from the user's earlier removed workflow tests belong in real database tests.

## Existing database rollout remains a separate decision

Migration 55 has not been applied to the existing database. Old upload-scope provenance is unknown; its restrictive policy leaves those jobs inaccessible to non-organization callers. Obtain the exact legacy-data/backfill decision before rollout. Do not infer scope from filenames, current uploader assignments or transfers. Migration 56 is also unapplied; when deployed, its contract literals must match the backend `import-contract.json`. New CSRF/logout/auto-map code itself needs no database migration, but backend and frontend clients must be updated together; direct mutation clients need the documented CSRF handshake.

## Open policy and later work

Full SRS was not found. Do not invent currency/rounding stage, tax/proration/negative-net rules, import create/update/partial-success semantics, reversal authority, transfer-time historical access, bulk formats/retention or bank upload format. Bulk PDF/PDF-Excel reports and notification persistence/delivery remain incomplete. No full security audit, exhaustive accessibility/deployment-cookie review, or 4,000-employee performance claim.

## Exact next prompt

Continue the existing SSGA application from Docs/project-status.md, Docs/requirements-matrix.md, Docs/continuation-plan.md and Docs/integration-testing.md. Preserve all uncommitted work. Extend import integrity coverage to concurrent jobs, mixed invalid rows, mid-commit rollback/retries and approval bound to exact staged content/version, using the disposable integration runner in both clone and `--clean` modes. Keep migrations 55 and 56 unapplied to the existing database pending the legacy-scope/backfill and rollout decisions. Do not modify shared data or global roles, deploy or push.
