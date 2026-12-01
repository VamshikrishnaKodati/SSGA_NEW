# Isolated integration and review

The existing application is tested against a disposable database. The default mode copies only the schema of the local database; `--clean` instead builds an empty database from `database/bootstrap-manifest.txt`, the reference identity seed and the synthetic fixtures. No employee rows, accounts, salary values or reference records are copied from the source. Synthetic fixtures supply 1 organization, 6 Wings, 50 Divisions and 50 employees. The application connects as the existing non-superuser/non-BYPASSRLS `ssga_app` role; clone mode preserves the source function owners, grants, triggers and RLS, and clean mode recreates them from the reviewed migrations.

## Run

Prerequisites: local PostgreSQL with `postgres` able to create databases, `ssga_app` able to log in, Java 21, Python, existing Maven/Node/Playwright dependencies and Chromium. This workstation uses server PostgreSQL 17.10 and PostgreSQL 18 client tools. No new dependency or global role changes were required.

From the repository root, `python scripts/run-integration.py` securely prompts for missing admin/app passwords. Alternatively export credentials in PowerShell without putting values in shell history:

```powershell
$adminSecret = Read-Host 'Local PostgreSQL admin password' -AsSecureString
$appSecret = Read-Host 'ssga_app password' -AsSecureString
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $adminSecret).Password
$env:SSGA_DB_PASSWORD = [System.Net.NetworkCredential]::new('', $appSecret).Password
python scripts/run-integration.py
```

Add `--clean` to build the database from the reviewed bootstrap manifest instead of cloning the installed schema. Add `--serve` to leave the tested synthetic application running for manual review. It uses frontend http://127.0.0.1:18731 and backend http://127.0.0.1:18081. The runner refuses occupied ports. Ctrl+C in the runner stops its children and drops only the generated `ssga_it_<12 hex characters>` database. An abrupt OS/process termination may require a separately checked cleanup of that exact generated database; never bulk-drop databases by prefix.

Synthetic login accounts: `it_maker`, `it_checker`, `it_finalizer`, `it_other`, `it_other_checker`, `it_employee`, `it_wing`, `it_own_org`. Their test-only password is `IntegrationOnly!2026`; these accounts are created exclusively in a newly generated disposable database. They are not credentials for the existing application database.

The normal backend now requires `SSGA_DB_PASSWORD` or Spring's `SPRING_DATASOURCE_PASSWORD` in its process environment; the tracked password literal was removed. `backend/.env.example` documents the variable but is not automatically loaded by Spring.

## Exact checks

```powershell
python -m unittest discover -s scripts -p test_run_integration.py
python scripts/run-integration.py
python scripts/run-integration.py --clean
```

The runner packages the backend, starts both isolated servers, and runs:

`npx --no-install playwright test --config playwright.integration.config.js`

The separate config prevents these tests from being included in existing shared-database browser runs. It requires a generated integration-database marker. Test implementation: `Frontend/integration/workflow.spec.js`.

- Division/wing employee API scoping and forbidden batch generation.
- Invalid entitlement validation and blocked submission.
- Real UI upload -> Auto-map using an unsaved selected type -> validation -> submission -> separate approver inbox -> third-user import finalization.
- API-assisted monthly payroll generation/verification/submission, concurrent approval (one 200, one 409), stale-version rejection and concurrent finalization (one 200, one 409).
- Statement generation/retry, exact decimal net 1000.45, cross-Division download denial, own-only statement list/detail/download even when a role is organization-scoped, and an employee's actual UI PDF download.
- An out-of-Division approver cannot read import-review totals, list the job or approve it. This returned 200 before the new scope policy.
- Persisted submission audit bindings, selected acting role, single approval, salary-row counts and snapshot total (`database/integration/assert-audit.sql`).
- Actual `ssga_app` connection denial across import jobs, sheets, issues, workflow/progress events, assignments, corrections and linked staging; unknown legacy scope denied to a Division caller; transaction-local identity clears after rollback (`assert-scope.sql`).
- CSRF session binding, missing/invalid/foreign/stale-token rejection, rotation after login and role activation, multipart rejection without a token, valid token renewal, server logout and UI sign-out surviving reload (`Frontend/integration/security.spec.js`). The existing API-assisted workflow sends valid tokens for permission/scope tests.
- Five Python tests guard cleanup names against shared databases and SQL metacharacters, and check the bootstrap manifest for unique existing files, required exclusions and the final scope/contract migrations.

No APIs are mocked in this integration suite. The unclassified CSV is Auto-mapped with the unsaved type selection, and mapping still requires explicit saving. Payroll mutations remain API-assisted; not every payroll UI control is covered. The employee screenshot was visually reviewed and is retained at `.integration.local/employee-review.png` with synthetic data only.

## Clean bootstrap

`--clean` applies `database/bootstrap-manifest.txt` in order to an empty generated database, then `database/seed_reference_identity.sql` (the roles and permissions required by migrations 41/48/49), then `database/integration/reset-reference-data.sql`, then the same synthetic fixtures and assertions as clone mode. The manifest documents why baseline, reset/demo, shared-data and unapplied user-account scripts are excluded; never replay the whole folder.

Both modes passed all 5 browser tests and the persisted audit/child-scope/identity checks on 26 November 2026; 5 Python tests pass. The clean schema differs from the source only by pg_dump formatting, `chk_employee_salary_values_amount_nonnegative` (created by migration 24 but absent from the source schema) and `USAGE` instead of the source's accidental `GRANT ALL ON SCHEMA public`. Clean mode remains opt-in; clone stays the default. Applying the manifest to an existing database is a separate, explicit migration decision.

## Scope migration and existing data

`database/55_import_scope_snapshot.sql` is applied only to disposable copies by this runner (in clone mode only if absent from the copied schema). It records upload scope in a server-side trigger, makes that snapshot immutable, and intersects existing permissive import policies with a restrictive organizational boundary. New organization-wide uploads require an organization-wide reviewer; narrower reviewers cannot acquire a whole wider-scope job through a role permission or explicit assignment.

Existing jobs have no provable upload-scope snapshot. The migration deliberately leaves them unknown and inaccessible to non-organization callers until a separately reviewed provenance backfill. It does not guess from filenames, request IDs, current uploader assignments or employee transfers. Review this compatibility impact before applying it to any existing database. The runner never applies migrations to the source database.

## Limits

Both modes verify disposable databases only. Clean mode proves the reviewed manifest can rebuild the integration schema; it does not convert this into a production migration plan, and it does not apply 55/56 to the existing database. Logs, schema-only dump and synthetic artifacts remain under ignored `.integration.local/`; the source database is read only for metadata/schema dumping. Admin credentials are excluded from application, build and browser child environments; only the app password reaches the backend.

Not exercised here: 4,000-employee performance, tax/proration policy, multi-sheet partial-commit rollback under a mid-commit error, concurrent imports, reissue/transfer history, every browser/cookie deployment combination, standalone staging scope without an import job, or every accessibility/report/download path. No security guarantee or full audit is claimed.


## CSRF and session API contract

The existing application uses Spring Security 7.1.1's session-backed repository and masked-token handling, following the [Spring CSRF reference](https://docs.spring.io/spring-security/reference/servlet/exploits/csrf.html). No readable CSRF cookie or localStorage token is introduced.

1. GET `/api/auth/csrf` using the same cookie jar as later requests. It is available before login and responds with `Cache-Control: no-store` and JSON containing `headerName`, `parameterName` and `token`.
2. Send that token using the returned header name (`X-CSRF-TOKEN`) on POST/PUT/PATCH/DELETE. Login also requires it. Safe GET/HEAD/OPTIONS/TRACE requests do not need a token.
3. Login and active-assignment changes clear the old token; obtain a fresh one before another mutation. The frontend shared helper does this before every unsafe request, so JSON and multipart callers use the current token. This costs one extra GET per mutation; optimization is deferred until measured.
4. POST `/api/auth/logout` with a current token returns 204, invalidates the session and clears authentication. GET does not sign out. Fetch a new token before the next login.

Missing, invalid, other-session and pre-rotation tokens return 403. A failed token fetch stops the client before sending the mutation; mutations are not retried automatically. Existing external API scripts must adopt this handshake and preserve cookies. Update backend and frontend together. Deployment cookie/CORS/HTTPS settings still need environment-specific verification; passing tests are not a security guarantee.

## Auto-map hint

`GET /api/import/jobs/{jobId}/sheets/{sheetIndex}/automap?importType=SALARY_ENTITLEMENTS` requests suggestions for the operator's current unsaved type. The server normalizes and validates the hint against the existing catalogue, keeps the upload-owner/RLS check, and does not persist it. Without the optional parameter it uses the existing confirmed/suggested type. Invalid types return 400. Four backend service tests cover the hint, legacy fallback, invalid types and inaccessible uploads; shared-helper and real UI tests cover the caller chain.

## Acceptance matrix

Run `python scripts/run-acceptance.py` from the repository root. This Windows workstation runner requires the existing Maven/Node/Chromium dependencies, PostgreSQL 18 client tools, Python with the installed `pypdf` and `openpyxl` packages, and local loopback PostgreSQL access as `postgres` and `ssga_app`. It packages the backend, bootstraps a new `ssga_it_<12 hex>` database from the manifest, and loads only synthetic fixtures. It verifies actual JDBC sessions and psql use that same database before running browser mutations. Both servers and the generated database are removed in `finally`.

The runner executes the five existing integration tests, eleven acceptance tests under `Frontend/acceptance/`, and `Frontend/tests/ssga-import.spec.cjs`. The separate acceptance config keeps the existing integration runner independent of acceptance-only credentials and restart controls. Credentials are loaded from the existing synthetic test setup into child environments. The workbook mapping is `Frontend/tests/fixtures/salary-mapping.json`; its two employees and five mapped components produce ten salary records.

| Matrix cases | Assertions |
| --- | --- |
| AUTH-01 | All three roles and their selected division appear in the UI and authenticated API response. |
| AUTH-02 | Expiring the browser session cookie returns to sign-in; logging in again reopens the existing validated job. |
| IMP-01, IMP-02 | Employee-only registration writes no salary rows; combined WIDE and LONG registrations create the correct employee/component/amount links. Preview and validation write neither employees nor salary values. |
| IMP-03, IMP-04 | Shared contract tests cover layout requirements; mobile mapping reports missing fields and displays the invalid sheet, row and amount field. Invalid input writes no salary values. |
| IMP-05 | A unique phone fallback commits to the expected employee. Missing identifiers, legacy duplicate phone values and conflicting identifiers block submission without salary writes. Existing unique constraints remain enabled. |
| APR-01, APR-02 | Assignment leaves a validated job ready to submit and absent from the checker inbox; submission changes status and makes it visible. |
| APR-03, APR-04 | Maker and outside-division approval attempts leave status unchanged. Approval/rejection events identify the actor and timestamp; rejection reason survives reopening. Outside-division access to workflow details remains denied. |
| FIN-01, FIN-02, FIN-04 | Maker/finalizer reopening preserves Approved and eligibility. Concurrent finalization produces one finalization event and the exact expected salary count, with API/UI/database status agreement after refresh. |
| FIN-03 | A real database lock pauses finalization. Refresh shows the last committed Approved state. The runner kills only its own backend, releases the test lock, restarts and rechecks database identity. Reauthentication and repeated finalization commit once. |
| PAY-01, PAY-02 | Payroll earnings 1100.50, deductions 100.05 and net 1000.45 match the fixture. Configured verification/approval/finalization gates run before statement generation. Text extracted from the downloaded PDF identifies the employee and October 2026; other-employee access is denied. |
| UX-01, UX-02 | Loading/error/empty inbox states are distinct and Retry recovers. Mapping and review actions work at 390px using keyboard activation and focus traversal, with no page overflow. |

Only the inbox-state test injects HTTP failures/empty responses. Import, payroll, PDF, authorization and backend-restart scenarios use the actual application and PostgreSQL.

Migration `57_import_rejection_visibility.sql` lets an active checker read their own rejected job and rejection event after it leaves the approval queue; migration 55's restrictive organizational scope still applies. The rejection event and status change share one transaction. The acceptance runner applies 57 only to its disposable database. Deploy this migration together with the backend workflow changes; it has not been applied to the existing application database.

These scenarios do not measure the configured server idle-timeout duration, cover every viewport or replace a full accessibility audit. Restart recovery is tested at a blocked pre-commit point, not at every possible instruction or infrastructure failure.


Temporary-identifier repair: `database/58_import_temp_hrms_allocator.sql` installs the allocator independently on an older database that already has the employee temporary-ID sequence and active-assignment helpers. It does not install migrations 55?57, invalidate approved jobs or change employee/salary rows. Migration 56 also accepts an allocator installed by this repair. Java consumes the complete text identifier returned by PostgreSQL. The acceptance regression removes/reinstalls the allocator in a disposable database and imports two synthetic registrations without HRMS IDs, proving allocation skips a conflicting ID in another division.


The upload page and operation-template Instructions share the contract's preparation checklist. Downloading a WIDE operation template selects WIDE; analysis also suggests the layout when a saved SSGA template is uploaded in a fresh session. Recognized Instructions/Lookups tabs remain reference sheets, Data is selected for mapping, and all three tabs can be uploaded together. The template Data sheet remains headers-only with a frozen header and text formats for identifiers. A real download/fill/upload/Auto-map/validation acceptance case proves the round trip without committing employee or salary records.

## Payroll calculation and workflow proof

Run `python scripts/run-acceptance.py --payroll-only`. This uses the same fresh bootstrap, synthetic accounts, live JDBC/psql identity check and cleanup as acceptance mode. It packages the backend without repeating backend unit tests and runs `Frontend/acceptance/payroll-proof.spec.js` against the real UI/API/PostgreSQL. The normal acceptance command excludes this separate fixture-dependent suite. No existing application database is used or modified.

`database/integration/payroll-proof.sql` supplies EMP-001 and EMP-002 in division 1, fixed components and an open October 2026 period. Expected employee gross/deduction/net amounts are 45000.00/3000.00/42000.00 and 27500.75/1750.50/25750.25. Expected batch gross/deduction/net amounts are **72500.75/4750.50/67750.25**. Independent integer-paise arithmetic checks every component and employee, not just the batch total. An out-of-division employee and future-effective salary value must be excluded.

The runner prints the evidence directory under `.integration.local/ssga_it_<12 hex>/payroll-proof/`. Keep that directory when sharing results: the synthetic database is removed after the run. Evidence includes expected amounts, baseline batch ID, API/database snapshots and UI screenshots at draft/submitted/rejected/approved/finalized handoffs, component drawers, decision history, audit actors/timestamps, rollback proof, released employee PDFs and extracted PDF text, effective-date results, percentage-policy results, and machine-readable Playwright/run results. A successful run verifies one finalization event, no duplicate components/statements, each employee's denied access to the other statement, and unchanged October PDF bytes after a November source revision.

| Cases | Coverage and limits |
| --- | --- |
| CAL-01 | Exact baseline components, employee totals and batch totals in UI, API, database and PDFs. |
| CAL-02, CAL-03 | A synthetic 10% BASIC_PAY rule produces 4000.00 from 40000.00. The current engine rounds percentage components HALF_UP to **whole rupees**, so 1000.05 × 10% becomes **100.00**, verified in API, stored line and PDF. This is not a two-decimal percentage-rounding policy. |
| CAL-04, CAL-07 | October uses effective basic 40000.00; November uses 43000.00. Other-division/future values are excluded and released October PDF hashes stay unchanged after a later source revision. |
| CAL-05 | A missing percentage base and deductions exceeding earnings return 409 naming the employee and reason; the transaction rolls back. Missing optional FIXED amounts become zero under the current policy. No required-FIXED-component setting is configured by this fixture. |
| CAL-06 | Partial: repeated component corrections preserve amounts and eight line records; duplicate monthly generation returns 409. **Full source-data draft recalculation is not implemented**, so that acceptance condition remains unproven. |
| CAL-08 | Not applicable to this fixture: there are no configured threshold/cap rules. SLAB components require explicit imported amounts; this suite does not invent a rule engine. |
| WF-01–04 | Draft and verification gates, submission/inbox visibility, denial of self-approval after role switching and outside-division approval, rejection reason visible to maker, correction/reverification/resubmission, retained history. |
| WF-05 | Reviewer identity/time and Approved UI state are verified; an observed approved batch version is attached. **The decision row itself does not persist that version**, leaving the version-history acceptance condition incomplete. |
| WF-06–08 | Concurrent finalization returns one 200 and one 409. A real blocked audit write is cancelled before commit: refresh shows Approved, no successful finalization or statements remain, and retry succeeds once. Finalized correction is denied. Both employees download their own PDFs and are denied the other's details/download. |

The payroll proof found and fixed a UI gap: the maker's approval-history action disappeared after rejection. It now remains available for rejected, approved, finalized and reopened batches. The failure test cancels one isolated pre-commit transaction; it does not simulate every infrastructure crash or validate statutory payroll policy.

## Priority role dashboards

The first dashboard build covers System Administrator, Salary / Payroll Operator and Approving Authority. Administrators get timestamped health, active/inactive account totals, available-role count, recent user/role access changes and administration shortcuts above analytics. Operators get their own import and payroll work queues; reviewers get separate import and payroll queues. Approved finalization queues depend on the active assignment's `payroll.finalize` permission and exclude the maker and recorded approver. They open the existing workflow, which remains authoritative for eligibility and writes.

All nine SRS dashboards show the configured active role/scope and a permitted primary action. Parent wing names are added to dashboard context from the authorized division response when the assignment only supplies a division. Changing assignment remounts the open page, clears unsaved page state and reloads scoped data even when the two assignments have identical permissions. Legacy `FINANCE_FINALIZER` accounts use a generic workflow dashboard; their title grants no finalization access. The more detailed widgets requested for the other six roles remain a later build.

Dashboard queues distinguish loading, empty and failure with Retry, expose refresh controls and show up to ten matching records. Import lists retain the existing server limit of 100 recent jobs. Import summaries now include an additive `workflow` context with period, recorded upload scope, permitted actor names and latest visible workflow event. The query uses the current RLS identity and tolerates databases without upload-scope columns; unknown scope is not invented. No schema migration is required. Payroll currently supplies maker/reviewer identity rather than a separate persisted submitter, so the dashboard labels the maker as "Raised by" and marks missing submission identity explicitly.

Direct links use `#/imports?jobId=<id>` and `#/payroll?batchId=<id>&periodId=<id>&divisionId=<id>`. Payroll links verify the requested period/division are returned within scope before opening details. Recent validated imports reopen at Review with recorded validation totals, without re-analysis or mapping writes. Earlier mapping steps stay locked because this build has no saved-mapping read endpoint; changing the workbook requires a new import. Unknown sheet/temporary-ID counts display a dash rather than zero.

Run `npx playwright test dashboard-work.spec.js dashboard-analytics.spec.js --workers=1` from Frontend for mocked role, scope-switch, permission, keyboard/mobile, queue-state and direct-link checks. The acceptance runner also exercises the real maker/checker/finalizer handoff, query metadata, unchanged validation version on resume, direct finalizer link, and outside-division list denial on a fresh database. Backend and frontend should be updated together so finalization queues receive the new import identity context.
