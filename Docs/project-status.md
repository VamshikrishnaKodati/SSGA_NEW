> **Current development update ? 4 December 2026:** the requested 16-item implementation/review is recorded in [requirements-matrix.md](requirements-matrix.md#requested-16-item-implementation-register--4-december-2026) and the final section of [integration-testing.md](integration-testing.md). Core feature changes and the new 4,000-employee release checks pass. Four existing SELF links and legacy import provenance still require owner decisions. Deployment was explicitly deferred by the user. The November 26 status below is historical.

# Project status - 26 November 2026

## Existing application

React 19 / Vite 8 (JavaScript), Spring Boot 4.1.1 / Java 21, PostgreSQL with JDBC and transaction-local RLS. The packaged application uses Spring Security 7.1.1, POI 5.5.1 and OpenPDF 3.0.5. Local PostgreSQL server is 17.10; client tools are 18. No framework/dependency replacement or new plugin installation.

Read root AGENTS.md and existing workflow documentation. Full SRS was not found; the supplied continuation requirements remain the interim reference. The existing tree already contains uncommitted changes across permissions, security, imports, staging, payroll, bank advice and tests; preserved them. No reset, push, deployment, external notification or shared application-data change.

## Completed milestones

- Statement identities now use the globally unique salary transaction ID so monthly and supplementary runs do not overwrite one another's PDF paths. Synthetic renderer/service regressions replace a machine-local real-payload dependency.
- Repaired demonstrated import audit SQL bindings, Boolean role lookup and selected-active-role checks. Added own-record statement access for `payslip.view_self`, while retaining scope and explicit own-record filtering. Inaccessible JDBC records return a non-revealing 404.
- Created a schema-only isolated integration runner, synthetic 6-Wing/50-Division/50-employee fixtures and real-role SQL assertions. Demonstrated a cross-Division import-review exposure and added migration 55 to record immutable server-derived upload scope and restrict related records. **55 is tested only on disposable copies, not applied to the existing database.**
- Enabled session-backed CSRF. `GET /api/auth/csrf` returns a non-cacheable session token; the shared frontend request helper fetches a fresh token before every unsafe request, including login, role selection and multipart upload. Tokens rotate after successful manual login/role activation. No automatic retry of mutations.
- Added framework server logout at `POST /api/auth/logout` (204), protected by CSRF. Both existing sign-out UI callers now await server logout and preserve an error on failure. A reload after sign-out stays unauthenticated.
- Fixed Auto-map for an unsaved sheet-type selection: UI -> shared API helper -> optional controller parameter -> validated service hint. Omitted hints retain the existing saved/detected behavior; invalid hints get 400; suggestions do not save mapping or grant upload access.
- Database passwords come from the process environment or secure prompts, not new command text/source/log copies. The existing tracked literal was removed earlier. Automatic approval review rejected credential recovery from Git history; that method was not executed. Validation used the password previously supplied by the user via secure prompts. No password rotation.
- Added an opt-in deterministic clean-database bootstrap. `database/bootstrap-manifest.txt` records the reviewed migration order and exclusions; `database/seed_reference_identity.sql` supplies the roles/permissions required by migrations 41/48/49; `database/integration/reset-reference-data.sql` clears them before synthetic fixtures. Clean and schema-clone runners each passed all 5 browser tests plus persisted assertions. Clean parity exposed and fixed two defects: migration 56 now enforces contract v3, and import progress rows join the import transaction instead of deadlocking on the uncommitted `import_jobs` foreign key. **55 and 56 remain unapplied to the existing database.**

Current production-code scope: `config/SecurityConfig.java`, `controller/AuthController.java`, `importer/ImportJobController.java`, `ImportJobAutoMapService.java`; `Frontend/src/services/api.js`, `App.jsx`, `components/AppShell.jsx`, `pages/ImportCenter.jsx`. This milestone changed `importer/ImportJobProgressService.java`, `database/56_import_contract_versions.sql`, `scripts/run-integration.py` and the new manifest/seed/reset files; earlier milestone changes remain. No SQL migration was needed for CSRF, logout or auto-map. Scope/callers were traced before editing; JSON/multipart callers and both sign-out controls are included. External unsafe API clients now need the CSRF handshake; update frontend/backend together.

## Verification

| Command | Actual result |
|---|---|
| `backend: .\mvnw.cmd test -q` | 116 passed, 0 failures/errors/skips |
| Backend package via runner | Passed |
| `Frontend: npm test` | 54 passed, including 7 shared-request regressions |
| `Frontend: npm run build` / `npm run lint` | Passed; existing large-bundle warning remains |
| `python -m unittest discover -s scripts -p test_run_integration.py` | 5 passed |
| `python scripts/run-integration.py` | Schema-clone mode: 5 real Chromium tests passed; persisted assertions passed; database removed |
| `python scripts/run-integration.py --clean` | Clean-bootstrap mode: 5 real Chromium tests passed; persisted assertions passed; database removed |
| `git diff --check` | Passed (existing CRLF normalization notices only) |

The request-helper regression initially had 6 failures and 1 pass before the fix; all 7 now pass. Real CSRF checks reject missing/invalid/foreign-session/stale tokens, including multipart uploads. Valid login/role activation/logout/token renewal pass. UI sign-out invalidates the server session and survives reload. The complete import UI now uses Auto-map on the unsaved type, then validation, submission, independent approval/finalization and employee PDF download. API-assisted payroll approval/finalization races yield one success and one conflict. Authorization tests now supply valid CSRF tokens so their 403 results do not mask scope/permission failures.

Earlier pre-existing baseline failures (resolved before this milestone): backend JDBC test-helper compilation errors, then four stale payroll fixture failures. The initial statement-collision regression reproduced two writes leaving one PDF. Existing Mockito dynamic-agent and frontend bundle-size warnings remain separate from failures.

Tests run only with synthetic data. Both runner modes use the actual non-superuser/non-BYPASSRLS `ssga_app`; clone mode copies the installed schema, and `--clean` rebuilds it from the reviewed manifest. Clean parity is proven for this fixture suite only, not as a production migration. UI/PDF screenshots contain only synthetic records. Review instance: http://127.0.0.1:18731 (backend 18081); [runbook](integration-testing.md) documents accounts, lifecycle, protocol and limits.

## Remaining limits

Migration 55 rollout needs an explicit legacy-scope provenance/backfill decision; old jobs otherwise become inaccessible to non-organization callers. The existing database therefore does not yet have that scope-policy fix. Migration 56 also remains unapplied; its guard literals must be kept in sync with `import-contract.json` when deployed. No 4,000-employee performance run, full security audit, exhaustive accessibility review, concurrent-import/mid-commit rollback coverage, or complete reissue/transfer/report/job-download coverage. Tax/proration/rounding/reversal/transfer policies still need the SRS or owner decisions. See [requirements](requirements-matrix.md), [continuation plan](continuation-plan.md) and [skills setup](skills-setup.md).
