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

First-release evidence: **3 December 2026**, disposable database
`ssga_it_d2d4f2066920`, **2/2 passed**. Live backend sessions and psql identity
matched before the committing test. The database was removed afterward. Saved
evidence is under `.integration.local/ssga_it_d2d4f2066920/payroll-proof/`, including
the eight-row import outcome, both employees' PDFs, API/database reconciliation
and `run-result.json`. This is synthetic workflow evidence, not payroll-policy
certification.

The accompanying first-release regression run passed **123 backend unit tests**,
**67 frontend unit tests**, **20 mocked browser checks**, **5 real integration
tests**, **11 acceptance tests**, and the original **ssga-import** test. Lint and
the production frontend build passed. The original wide workbook committed
**10** salary values; the separate two-employee LONG proof committed **8**.
The broader run used `ssga_it_f5d327ec835a`, verified the same live JDBC/psql
identity and removed its database afterward. These test counts do not imply the
remaining checklist items or statutory payroll rules have been certified.

Run `python scripts/run-acceptance.py --payroll-only`. This uses the same fresh bootstrap, synthetic accounts, live JDBC/psql identity check and cleanup as acceptance mode. It packages the backend without repeating backend unit tests and runs `Frontend/acceptance/payroll-proof.spec.js` against the real UI/API/PostgreSQL. The normal acceptance command excludes this separate fixture-dependent suite. No existing application database is used or modified.

`database/integration/payroll-proof.sql` supplies EMP-001 and EMP-002 in division 1, fixed component definitions and an open October 2026 period. The eight baseline salary values come from the real upload, mapping, validation, independent approval and commit of `Frontend/tests/fixtures/payroll-proof.xlsx` with `payroll-proof-mapping.json`; they are not SQL-seeded. The workbook has eight LONG rows (two employees × four components). Its effective dates avoid overlap with deliberately seeded future revisions. The test reconciles all eight committed values before generating payroll. Expected employee gross/deduction/net amounts are 45000.00/3000.00/42000.00 and 27500.75/1750.50/25750.25. Expected batch gross/deduction/net amounts are **72500.75/4750.50/67750.25**. Independent integer-paise arithmetic checks every component and employee, not just the batch total. An out-of-division employee and future-effective salary value must be excluded.

The runner prints the evidence directory under `.integration.local/ssga_it_<12 hex>/payroll-proof/`. Keep that directory when sharing results: the synthetic database is removed after the run. Evidence includes expected amounts, baseline batch ID, API/database snapshots and UI screenshots at draft/submitted/rejected/approved/finalized handoffs, component drawers, decision history, audit actors/timestamps, rollback proof, released employee PDFs and extracted PDF text, effective-date results, percentage-policy results, and machine-readable Playwright/run results. A successful run verifies one finalization event, no duplicate components/statements, each employee's denied access to the other statement, and unchanged October PDF bytes after a November source revision.

| Cases | Coverage and limits |
| --- | --- |
| CAL-01 | Exact baseline components, employee totals and batch totals in UI, API, database and PDFs. |
| CAL-02, CAL-03 | A synthetic 10% BASIC_PAY rule produces 4000.00 from 40000.00. The current engine rounds percentage components HALF_UP to **whole rupees**, so 1000.05 × 10% becomes **100.00**, verified in API, stored line and PDF. This is not a two-decimal percentage-rounding policy. |
| CAL-04, CAL-07 | October uses effective basic 40000.00; November uses 43000.00. Other-division/future values are excluded and released October PDF hashes stay unchanged after a later source revision. |
| CAL-05 | A missing percentage base and deductions exceeding earnings return 409 naming the employee and reason; the transaction rolls back. Missing optional FIXED amounts become zero under the current policy. No required-FIXED-component setting is configured by this fixture. |
| CAL-06 | Full source-data recalculation is verified for the maker's calculated DRAFT monthly batch. A changed allowance reaches UI/API totals; stale and concurrent requests allow one replacement; invalid sources roll back row IDs/version and amounts; repeated stable sources retain exactly eight lines. Confirmation and a reason are required. Other states and protected held/transferred rows are refused. |
| CAL-08 | Not applicable to this fixture: there are no configured threshold/cap rules. SLAB components require explicit imported amounts; this suite does not invent a rule engine. |
| WF-01–04 | Draft and verification gates, submission/inbox visibility, denial of self-approval after role switching and outside-division approval, rejection reason visible to maker, correction/reverification/resubmission, retained history. |
| WF-05 | Reviewer identity/time, Approved UI state, and the exact approved batch version agree in the API and `salary_approvals.batch_version`. New decisions capture the version transactionally; historical null versions remain explicitly unrecorded. |
| WF-06–08 | Concurrent finalization returns one 200 and one 409. A real blocked audit write is cancelled before commit: refresh shows Approved, no successful finalization or statements remain, and retry succeeds once. Finalized correction is denied. Both employees download their own PDFs and are denied the other's details/download. |

The payroll proof found and fixed a UI gap: the maker's approval-history action disappeared after rejection. It now remains available for rejected, approved, finalized and reopened batches. The failure test cancels one isolated pre-commit transaction; it does not simulate every infrastructure crash or validate statutory payroll policy.

## Priority role dashboards

The first dashboard build covers System Administrator, Salary / Payroll Operator and Approving Authority. Administrators get a unified Needs attention queue, three administration shortcuts, timestamped health, account totals and recent access changes. Operators get My work; reviewers get Approval inbox. Both use the shared Import/Payroll filters. Approval and finalization filters follow active permissions. Finalization items depend on the active assignment's `payroll.finalize` permission and exclude the maker and recorded approver. They open the existing workflow, which remains authoritative for eligibility and writes.

All nine SRS dashboards show the configured active role/scope and a permitted primary action. Parent wing names are added to dashboard context from the authorized division response when the assignment only supplies a division. Changing assignment remounts the open page, clears unsaved page state and reloads scoped data even when the two assignments have identical permissions. Legacy `FINANCE_FINALIZER` accounts use a generic workflow dashboard; their title grants no finalization access. The other six SRS dashboards now include their scoped administration, report, published-statement or audit widgets; existing report/audit components are reused.

The unified dashboard work queue distinguishes loading, compact empty counts, source failure and per-item readiness failure with Retry. Other records remain visible when one readiness request fails. It exposes refresh controls and paginates ten matching records per page. Import lists retain the existing server limit of 100 recent jobs. Import summaries now include an additive `workflow` context with period, recorded upload scope, permitted actor names and latest visible workflow event. The query uses the current RLS identity and tolerates databases without upload-scope columns; unknown scope is not invented. No schema migration is required. Payroll summaries resolve the recorded submitter from the latest scoped PAYROLL_SUBMIT audit event. The checker sees that actor separately from the maker; older records without an accessible submission event explicitly show an unrecorded submitter.

Direct links use `#/imports?jobId=<id>` and `#/payroll?batchId=<id>&periodId=<id>&divisionId=<id>`. Payroll links verify the requested period/division are returned within scope before opening details. Recent validated imports reopen at Review with recorded validation totals, without re-analysis or mapping writes. Earlier mapping steps stay locked because this build has no saved-mapping read endpoint; changing the workbook requires a new import. Unknown sheet/temporary-ID counts display a dash rather than zero.

Run `npx playwright test dashboard-work.spec.js dashboard-analytics.spec.js --workers=1` from Frontend for mocked role, scope-switch, permission, keyboard/mobile, queue-state and direct-link checks. The acceptance runner also exercises the real maker/checker/finalizer handoff, query metadata, unchanged validation version on resume, direct finalizer link, and outside-division list denial on a fresh database. Backend and frontend should be updated together so finalization queues receive the new import identity context.

## Remaining-checklist implementation and deployment

Migration `database/59_payroll_review_version_and_sources.sql` is additive: it
adds nullable approval-version and frozen salary-source metadata, plus the
restricted `app.reset_draft_payroll` routine. It does not rewrite historical
approvals or salary values. The application role retains no broad DELETE grant
on salary transactions. Reset validates maker, active preparation permission,
division/period scope, open period, DRAFT monthly state, reviewed version, reason
and protected rows; reset and completed recalculation audits share the caller's
transaction. A failed calculation rolls everything back.

Deploy backend/frontend with migration 59. On an existing database with the
previous application schema, apply only that migration with an authorized
schema owner; do not run the clean-bootstrap manifest or integration fixtures.
Keep an appropriate schema backup. Existing account assignments and role
permission grants are unchanged. Older salary lines/approval decisions without
new metadata remain readable and are marked as unrecorded.

`Frontend/acceptance/z-checklist.spec.js` exercises real import/payroll
notifications, assignment switching, returned work and independent finalization
links; authorized contextual monthly defaults and refresh; and scoped audit
summaries with private source fields excluded. Mocked dashboard browser checks
cover all nine role entry points, the six expanded dashboards, reports, job
pagination/search/status filters, catalog compatibility, and active-assignment
permission presentation. Payroll recalculation and decision-version evidence
are part of `Frontend/acceptance/payroll-proof.spec.js`.


### Completed checklist verification - 3 December 2026

All ten items in the workflow guide's **Completed checklist release** are
implemented. Final verification passed:

| Check | Result |
| --- | --- |
| Backend unit tests | 127 passed; no failures, errors or skipped tests |
| Frontend unit tests | 72 passed |
| Frontend lint and production build | Passed; existing large-bundle warning remains |
| Mocked dashboard/analytics browser tests | 27 passed |
| Real integration tests | 5 passed |
| Real acceptance tests, including checklist scenarios | 14 passed |
| Original `ssga-import.spec.cjs` | Passed; committed exactly 10 salary values |
| Separate payroll import-to-PDF proof | 2 passed; imported exactly 8 source values |
| Final LONG/WIDE editor visibility and contextual defaults regression | 3 checklist tests passed |

The full integration/acceptance/import run used `ssga_it_a0419f21e656`.
The separate expanded payroll proof used `ssga_it_63d5be8063e7`; evidence is
retained in `.integration.local/ssga_it_63d5be8063e7/payroll-proof/`, including
`run-result.json`, recalculation/concurrency/rollback evidence, recorded
approval versions and employee PDFs. The final mapping regression used
`ssga_it_4aa31b792726`. Every committing run verified actual live backend JDBC
sessions and psql against the same disposable database. All these databases
were removed afterward. No committing browser test used `ssga_new_db`.

Migration 59 was then applied to the local development `ssga_new_db` after a
schema-only backup at `.integration.local/dev-schema-before-59.sql`. Approval
records (24), salary values (575), payroll transactions (41) and role assignments
(34) were unchanged by the migration. `ssga_app` has EXECUTE on the scoped reset
routine and still lacks DELETE on salary transactions. The deployment record
is `.integration.local/dev-migration-59-result.json`. The updated backend
returned HTTP 200 on `http://127.0.0.1:8081/api/health`; its JDBC sessions use
`ssga_new_db` as `ssga_app`. The frontend returned HTTP 200 on
`http://127.0.0.1:5173`.

Older import-scope migrations 55-57 remain a separate existing-database
migration/backfill concern described above; they were not silently applied as
part of this additive rollout. Historical source/version metadata is not
backfilled. This verification does not certify statutory payroll policy or
replace a full production security/accessibility audit.

[Real synthetic reviewer notification handoff](screenshots/reviewer-notifications.png)


## Dashboard redesign verification - 3 December 2026

UI/UX Pro Max CLI **2.15.0** was installed and initialized for Codex. The user
supplied the P0-P3 redesign checklist as the design reference. The first
Administrator layout passed desktop/mobile, keyboard and state checks before
its shared patterns were adopted across the nine SRS roles and the
permission-gated Finalizer view. Detailed analytics now live in
**Reports > Analytics**.

| Priority | Implemented and checked |
| --- | --- |
| P0 | One combined queue with workflow and record-type filters; compact empty counts; recorded status, period/division, actor, next actor and actual record links; only three admin quick links. Batch #37 and its named checker/finalization action are above the desktop fold in the browser fixture. A synthetic System Administrator also opens real approved import/payroll records using actual backend permissions. |
| P1 | Existing green tokens/components, consistent panel headings and spacing, readable small captions, tabular numeric values and right-aligned numeric table columns, wrapped division names, stacked phone work items, pressed filter state, visible keyboard focus and 44px mobile button heights. Computed contrast assertions cover dashboard captions, metadata, status text and controls in the representative Administrator fixture. |
| P2 | Every view has its requested task-first section. Wing status prioritizes recorded issues, then oldest waiting submissions; no unconfigured overdue deadline is inferred. Returned operator work precedes blocked/preparation work and ready-to-submit records. Reports, own issued statements and audit search reuse existing components. |
| P3 | Desktop/mobile screenshots for all ten views, role and scope changes clearing stale work/counts, keyboard shortcut/record links, loading/empty/source-failure/per-item-failure/full-failure and Retry, plus real maker/checker/finalizer/private employee PDF regression. |

Final checks passed: **127 backend unit tests**, **72 frontend unit tests**,
**34 mocked dashboard/analytics browser tests**, lint and production build.
Three focused checks reverified the final caption/heading styles, computed
contrast, all ten responsive views and the batch #37 record action. The build
retains its existing large-chunk warning; this change adds no runtime package.

The final full run used `ssga_it_8b27a862cad9`: **5 integration tests**, **15
acceptance tests** (including the real System Administrator queue), and the
original `ssga-import` test all passed. The latter committed exactly **10**
salary values. Separate expanded payroll proof `ssga_it_1e41bf710971` passed
**2/2**, including source import, independent workflow handoffs, recalculation,
concurrency/rollback protection and private frozen employee PDFs. Its evidence
remains in `.integration.local/ssga_it_1e41bf710971/payroll-proof/`.

Each committing run verified actual JDBC sessions and psql against the same
disposable database and removed that database afterward. The local development
database's accounts, grants and payroll records were not used as test data.
A final health check returned HTTP 200 for backend port 8081 and frontend
port 5173. Existing production migration/backfill requirements are unchanged.

Screenshots: [real synthetic Administrator queue](screenshots/dashboard-admin-real.png)
and [375px stacked Administrator work items](screenshots/dashboard-admin-mobile.png).
These automated checks do not replace a full assistive-technology audit or
payroll-policy certification.


### P0 batch #37 acceptance follow-up

The running dashboard queue now uses the exact payroll handoff label
**Approved · Finalization pending**. A read-only check of the local
`ssga_new_db` confirmed that payroll batch **37** exists with status
**APPROVED**; no live batch or permission assignment was modified.

The dashboard browser suite passed **35/35** checks, including the batch #37
record link, its finalization action above the desktop fold, stacked phone
metadata, and independent readiness-failure Retry at **1440px and 375px**.
Other import/payroll records remain visible while that row fails. The focused
navigation assertion also checks that opening #37 renders the actual batch
heading, Approved context and finalization confirmation action, not just a changed URL. These UI failure
scenarios use synthetic browser fixtures; real System Administrator backend
permission evidence remains recorded in the preceding full acceptance run.
Lint and production build passed; the existing bundle-size warning remains.
The nine other dashboard views retain the same verified shared styles.


## Role handoff and Vercel staging preparation

The Operator, Approving Authority and Finalizer now use distinct task views.
Operator My work contains editable DRAFT/REJECTED/REOPENED batches, with
recorded rejection remarks, blocking readiness issues and verified ready-to-
submit state. Submitted/approved records leave the actionable maker queue;
the separate submitted count remains available. Approval Inbox links directly
to `#/approvals?batchId=<id>` and opens the existing review drawer only after
checking the requested ID against the authorized batch list. Import review
continues to open the actual import record.

Ready for finalization displays recorded approver/time and readiness. The
Finalizer's **Import approved data** and **Finalize & lock payroll** row actions
open the corresponding existing workflow; they do not commit from the queue.
Finalization still requires the existing version/eligibility/confirmation and
independent actor checks. Historical missing approval times are explicitly
unrecorded. Individual metadata failures remain retryable without hiding other
records. Employee starts with the latest issued statement and **Download PDF**.
The remaining administration/report/audit views retain their scoped first
sections and shared responsive patterns.

`Frontend/acceptance/zz-role-dashboards.spec.js` uses one synthetic batch across
Operator submission, Checker rejection/approval and Finalizer confirmation,
checks the exact ID at each handoff, checks that previous actionable queues
clear after refresh, denies an out-of-scope user, then downloads the issued
statement from the Employee dashboard. It uses the same disposable database
and live JDBC/psql identity guard as the existing acceptance runner.

### Vercel project

A separate **ssga-web** project was created and linked under the authenticated
Vercel account. The existing Journey Plan project was not changed. No SSGA
production deployment or public domain is claimed yet. `.vercel/project.json`
and the CLI-created `.env.local` are Git-ignored. `.vercelignore` restricts
uploads to frontend source/build inputs plus the shared import-contract JSON;
backend application code, test fixtures, database data and local secrets are
excluded.

**External deployment prerequisites still missing:** an owner-approved staging
hosting account/VM, managed PostgreSQL staging instance and app-role access,
credential/secret locations, and the real public HTTPS backend URL. Do not
forward Vercel requests to localhost or expose the development database. Use
synthetic payroll data in staging. The backend requires persistent import and
statement storage, a supported Java runtime, secure session cookies behind its
trusted HTTPS proxy, and a compatible reviewed database schema.

Once the owner provisions staging:

1. Deploy the Spring Boot backend to the dedicated staging host, with PostgreSQL
   restricted to that backend, port 8081 internal and HTTPS exposed through the
   trusted proxy. Supply `SPRING_DATASOURCE_URL`, `SPRING_DATASOURCE_USERNAME`
   and `SPRING_DATASOURCE_PASSWORD` from the host's secret store; do not copy
   local development data or commit connection strings.
2. Verify the real backend HTTPS health endpoint. Copy
   `vercel.staging.example.json` to `vercel.json` at the repository root and
   replace `REPLACE_WITH_STAGING_BACKEND` with the confirmed HTTPS origin.
   Vercel builds from the repository root because frontend mapping imports the
   backend's shared JSON contract. Keep relative `/api/...` paths; the rewrite
   forwards `/api/:path*` to that origin's `/api/:path*` with private/no-store
   caching. This follows [Vercel's external rewrite configuration](https://vercel.com/docs/routing/rewrites).
3. Create a Vercel preview for the linked **ssga-web** project, verify the API
   proxy and session test, then deploy to production using Vercel CLI after
   the checks pass. Use `ssga-web.vercel.app` only if Vercel assigns it.
4. Inject `SSGA_STAGING_BASE_URL`, `SSGA_STAGING_USER` and
   `SSGA_STAGING_PASSWORD` locally from the approved secret store, then run
   `npx playwright test --config playwright.staging.config.js` in Frontend.
   This uses the actual sign-in page, verifies `/api/auth/me`, reloads the
   browser page and confirms the same session/user remains authenticated.
   Its preflight reports every missing input at once. It has not been run
   against Vercel because the backend URL and staging credentials do not exist
   yet. Never share the deployment as working before this test passes.


### Role-dashboard final verification (3 December 2026)

The full guarded regression completed against disposable database
`ssga_it_1c80306f7d2b`: **5 integration tests**, **16 acceptance tests** and the
original import test all passed. The original import committed exactly ten
salary values; the database was removed afterward. The backend's unchanged
unit suite passed **127 tests** in the preceding package run. Frontend unit
checks passed **73 tests**, and the dashboard/analytics browser suite passed
**39 checks**. A focused follow-up checks that a finalization-only assignment
uses Finalizer actions based on its permissions, irrespective of its title.
Lint and production build passed with the existing large-chunk warning.

The real dashboard handoff used payroll batch **4** in that synthetic database.
Evidence is `.integration.local/role-dashboard-evidence/handoff.json`, with the
same batch ID, recorded checker and approval time, one successful finalization,
previous actionable queues cleared after reload, out-of-scope denial and the
Employee PDF download. The adjacent screenshots show Operator ready/returned,
Checker inbox, Finalizer ready and Employee latest-statement views. Local
application accounts, role grants and payroll records were not modified.

Staging session-test preflight was checked without a network login: it reports
all missing variables, refuses HTTP and accepts HTTPS test discovery. The
actual Vercel sign-in/session-reload test remains **not run**, since the
owner-approved staging host, managed PostgreSQL, access/secret locations and
public backend HTTPS URL are still unprovisioned. The template is deliberately
inactive: `vercel.json` has not been created with a placeholder destination,
and the new Vercel project has not been published as a working application.
Leave demo-login controls disabled for hosted deployments and supply smoke-
test credentials only to the test process through the approved secret store.


### Recorded submitter follow-up

Payroll summary/detail responses now include nullable `submittedBy` and
`submittedByName`, resolved from the latest **PAYROLL_SUBMIT** audit event
inside the existing scoped database identity. This is an additive API change;
no schema migration or permission grant is added. The Checker displays that
recorded actor, rather than assuming the maker submitted the batch. A second
real acceptance case creates another authorized preparer, submits the original
maker's batch as that user and verifies both distinct identities in the API
and Checker dashboard.

Final guarded run: **5 integration + 17 acceptance + original import test
passed** on `ssga_it_2776e57b0e7c`; its live JDBC/psql identity matched and the
database was removed afterward. The unchanged original import committed ten
salary values. Backend unit tests passed **127** checks; frontend unit tests
passed **73**. The **39-case** browser suite and focused permission/actor/
Finalizer checks passed. Production frontend build and lint passed, retaining
the existing bundle-size warning. The local backend was restarted from the
updated JAR and its health endpoint returned HTTP 200. Existing local sessions
may need sign-in again after that restart.

The latest same-batch evidence and screenshots are retained under
`.integration.local/role-dashboard-evidence/`. Repository copies are
[Operator ready](screenshots/dashboard-operator-ready.png),
[Operator returned](screenshots/dashboard-operator-returned.png),
[Checker inbox](screenshots/dashboard-checker-inbox.png),
[Finalizer ready](screenshots/dashboard-finalizer-ready.png) and
[Employee latest statement](screenshots/dashboard-employee-latest.png).
The separate Vercel **ssga-web** project remains prepared, **not deployed**;
its actual public-session/reload test is still blocked on staging provision.


### Payroll Batches list and Batch Detail header (2026-12-03)

The entry screen combines period, wing, division and Load batches. It hides the workflow tracker, Back/Next footer and search until appropriate: the tracker and workflow navigation belong to an opened batch, while search appears after batches load. Batch rows show status, the available reviewer and next action, and Open batch. Missing reviewer details direct the operator to the record history rather than inventing a decision.

Opening a batch hides the scope selector and puts its ID, division, period, run type, status and next permitted action first. Approved batches show Finalization pending and retain the existing independent-finalizer eligibility and confirmation checks.

Scope-summary failure preserves loaded batches. Retry readiness check reloads only that summary. Generation requires a loaded summary; monthly generation also requires eligible employees and no existing monthly batch. Closed periods retain historical batches without new-run controls.

Validation: frontend lint and production build passed; 73 unit tests and 38 mocked dashboard/browser tests passed, including 1440px/375px layouts, independent readiness retry, eligible/zero-eligible new runs, historical closed periods and batch #37 direct finalization navigation. The build retains its existing chunk-size warning. No live payroll mutation or import-to-PDF run was performed for this UI change. The opened record retains its existing detailed workflow navigation; the proposed five-stage path and detail tabs are subsequent work.


### Employee/component readiness before generation (2026-12-03)

Payroll processing now fetches the actual eligible employee list with Check readiness before enabling Generate salary. The read-only `GET /api/payroll/batches/generation-readiness` endpoint uses the generation service's existing employee selection, effective salary-source loader and component resolver. It returns all unresolved components by employee, plus run-level blockers such as an existing monthly batch. It does not create a payroll batch, transactions, audit decisions or statements. Generation still independently validates current inputs at commit time.

The frontend distinguishes unavailable readiness, blocked inputs and ready-to-generate inputs. Employee rows expand by mouse or keyboard to show component codes and correction guidance; Fix inputs opens the existing scoped import workflow. Recheck readiness is required after an approved correction, and changing period, division or run type clears the previous confirmation. The included count comes from the generation selection, including basic-pay-only employees and held/paid exclusions, rather than inferring eligibility from the old scope aggregate.

Validation: 133 backend unit tests, 73 frontend unit tests, 40 dashboard/browser tests, lint and production build passed. The missing-INCOME_TAX scenario passed at 1440px and 375px, including loading failure/retry, explicit zero inputs, disabled generation, keyboard expansion, hover contrast and scope denial. Local backend and frontend API-proxy health both returned HTTP 200 after refreshing the backend.

A real-backend run used disposable database `ssga_it_2c322b143a38`, with live JDBC/psql identity verified before tests. All three tests passed: the existing two role-dashboard handoff cases and a new two-employee readiness case. The latter confirmed one missing tax component, no committed payroll rows on failed generation, out-of-scope denial, an actual maker/checker/finalizer-approved salary-input correction, a successful recheck and exactly two generated employee transactions. The runner removed the disposable database. Test credentials stayed local and were not printed.

The payroll/PDF proof's Open button selector was updated to Open batch. Its rollback fixture now holds an audit-table SHARE lock, which blocks audit writes while allowing status reads; the previous ACCESS EXCLUSIVE lock also blocked the status query that the test was intended to inspect.


The final monetary/PDF rerun passed both cases on `ssga_it_a437c7f76438`: exact earnings/deductions/net, configured percentage rounding, required/optional inputs, excessive deductions, independent handoffs, rollback while audit writes are blocked, concurrent finalization with exactly one commit, frozen statement hashes and private employee PDF access. Backend/psql identity was verified and the database removed. Evidence is under `.integration.local/ssga_it_a437c7f76438/payroll-proof`. The logged denial from `reset_draft_payroll` is an expected negative permission test, not a failed proof.


## Remaining 16-item development scope ? 4 December 2026

The full SRS v1.0 was compared with current code. See [the current requirements register](requirements-matrix.md#requested-16-item-implementation-register--4-december-2026) for all 16 requested items and their limits. The user authorized implementation and verification and explicitly deferred deployment until development is finished. Existing uncommitted application work was preserved.

Implemented: recorded employee revision reports; CSV/Excel/PDF for Division, Wing, organization, employee history, revisions and recent-month comparison; Wing exports matching their displayed aggregation; combined PDFs, individual-PDF ZIP and component-detail Excel from finalized/issued snapshots. Download paths retain scope checks, require appropriate permissions, bound output size/count, neutralize spreadsheet formulas and record export/download audit events.

Account/session fixes: anonymous reset endpoints retain CSRF; unknown accounts receive generic success; token reset is atomic and rejects expired/reused tokens; the existing ten-character admin password minimum is reused. Existing sessions refresh account/assignment/permission state, so disabled/locked accounts or revoked assignments cannot retain access. User create/update/SELF assignment now requires a valid employee linkage. This does not configure email delivery or invent a failed-attempt lockout policy.

Statement issuance/reissue uses the existing batch lock and immutable-statement supersession metadata. Stored PDFs are read only within the storage root, size-bounded and SHA-256 verified; corrupt or escaping files are refused. Missing files can be reconstructed from the frozen payload only if the recorded hash still matches. This preserves the historical bytes and avoids re-rendering thousands of PDFs during packaging.

Verification outcomes:

| Check | Actual result |
|---|---|
| Backend tests / packaging | 140 passed, zero failures/errors/skips; package succeeded |
| Frontend unit / lint / build | 74 passed; lint/build passed; existing large-chunk warning remains |
| Mocked browser regression | 50 passed, including new report formats, mobile layout, keyboard focus and bulk controls |
| Python manifest/config checks | 7 passed; eight source-config checks true |
| Real integration | 5 passed |
| Real acceptance | 17 broad cases passed; two fixture/assertion failures corrected and both passed separately in the focused rerun |
| Original salary workbook | Passed; exactly 10 salary values committed on disposable data |
| Payroll/PDF proof | 2 passed: independent handoffs, amounts/rounding, effective dates, rollback, concurrency, private/frozen PDFs |
| New release checks | 8 passed: revisions/scope, 18 report-format combinations, three bulk formats, reissue races, reset/lockout/deactivation, concurrent import/rollback/retry, data quality/audit privileges, revocation and load |
| Source quality | READ ONLY transaction over local 120-employee dataset: five employee/salary checks returned zero findings; four existing SELF accounts lack employee links; 385 historical audits lack IP |
| Local app | Backend and frontend API-proxy health returned HTTP 200 after update |

The broad run used `ssga_it_548bcdd81d74`; the two corrected acceptance cases used `ssga_it_a692d8021e59`. New release/load proof used `ssga_it_5da324067f66`. Every run verified live JDBC and psql identity, used the real non-BYPASSRLS application role and removed its disposable database. Test builds now use private source/build directories, so the user's running development JAR is never replaced by a test package. Component IDs and employee eligibility in acceptance fixtures no longer depend on earlier cases. Historical failure logs remain available; no failed run is relabeled as a single successful broad run.

### Measured 4,000-employee workload

Six synthetic Wings, 50 Divisions, 4,000 employees, four concurrent sessions and 32 mixed read requests. Monthly generation took **98.760 s**; verification/approval/finalization/individual statement phase **128.726 s**. Reads: p50 **594 ms**, p95 **2,631 ms**, max **2,667 ms**, meeting the chosen 3,000-ms normal-response comparison for this local sample. The full ZIP request took **27.523 s**, returned **70,665,877 bytes**, and the database contained exactly **4,000 issued statements** for the period. Zero errors. Large batch/package operations are measured separately from normal reads; this is not a production SLA or statutory payroll certification.

Evidence: `.integration.local/remaining-work/final-verification.json`, `release-evidence/performance-4000.json`, real report/bulk files, browser logs, `backend-unit-result.json` and `focused-regression-result.json`. Reproduce with `python scripts/run-release-checks.py`; `python scripts/run-acceptance.py --release` selects the new suite, `--regression` selects the two formerly failing acceptance fixtures, and `--payroll-only` selects the separate payroll proof. Use environment-supplied credentials where PostgreSQL does not permit the verified local loopback authentication. No credentials are embedded in source, command text or logs.

### Local rollout and remaining limits

Existing migration 32 and additive migration 60 were applied to **local development only**, after `.integration.local/remaining-work/dev-schema-before-reset-audit.sql`. Counts stayed unchanged: employees 120, salary values 575, salary transactions 41, users 35, assignments 35. The local backend runs the release-tested private JAR; existing browser sessions may need sign-in after restart. No shared payroll records, account grants or legacy import-scope mappings were changed.

Migration 60 attributes future audit events to the direct HTTP peer IP and a server-generated request ID; it never trusts forwarding headers or fabricates old attribution. Four existing SELF-account mappings require authoritative owner decisions. Old imports still need the previously documented migrations 55-57 provenance/backfill decision. Those migrations were tested on disposable databases, not silently applied locally. Existing policy values and rounding remain unchanged.

Per the user's explicit instruction, production/staging deployment and its TLS/cookie/encryption/backup verification are deferred. The production source profile requires an owner-supplied session timeout and secure cookies, reset dev mode is off, errors avoid internal details, and frontend security headers are configured. Full denied/view-event audit coverage, retention, reset delivery, attempt-lockout thresholds and full assistive-technology review are not certified by these checks.
