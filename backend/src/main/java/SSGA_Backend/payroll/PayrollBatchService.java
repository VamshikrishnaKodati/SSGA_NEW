package SSGA_Backend.payroll;

import java.math.BigDecimal;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;

/**
 * Payroll batch generation (Phase B).
 *
 * <p>Generates one DRAFT batch per (period, division, run type). Each employee
 * found in the division with effective salary values gets a salary transaction
 * with one line per active salary component; gross is the sum of EARNING lines,
 * total deductions is the sum of DEDUCTION lines and net = gross - deductions,
 * matching the workbook's Payroll_Expected sheet.
 *
 * <p>Rows are written under PostgreSQL RLS, so division/employee scope is
 * enforced by the database policies as well as the explicit checks here.
 */
@Service
public class PayrollBatchService {

    private static final String DEFAULT_RUN_TYPE = "MONTHLY";

    /** Pays the regular monthly salary for a division. */
    static final String MONTHLY_RUN_TYPE = "MONTHLY";

    /**
     * Pays rows a regular run left out (held rows, late adjustments, arrears)
     * without reopening the locked ledger.
     */
    static final String SUPPLEMENTARY_RUN_TYPE = "SUPPLEMENTARY";

    /**
     * Payroll run types the generation engine actually supports. A supplementary
     * run reuses the regular calculation rules; it only differs in which
     * employees it picks up.
     */
    static final java.util.Set<String> SUPPORTED_RUN_TYPES =
            java.util.Set.of(MONTHLY_RUN_TYPE, SUPPLEMENTARY_RUN_TYPE);

    private final JdbcTemplate jdbcTemplate;
    private final RlsContext rlsContext;

    public PayrollBatchService(JdbcTemplate jdbcTemplate, RlsContext rlsContext) {
        this.jdbcTemplate = jdbcTemplate;
        this.rlsContext = rlsContext;
    }

    @Transactional(transactionManager = "dataSourceTransactionManager", readOnly = true)
    public PayrollGenerationReadinessResponse generationReadiness(
            long periodId, long divisionId, String requestedRunType) {
        rlsContext.setCurrentUser();
        String runType = normalizeRunType(requestedRunType);
        Period period = requireOpenPeriod(periodId);
        Division division = requireDivision(divisionId);
        if (period.organizationId() != division.organizationId()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "The selected division does not belong to the payroll period's organization.");
        }
        if (!canAccessDivision(divisionId)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN,
                    "You do not have access to this division.");
        }
        List<String> issues = new ArrayList<>();
        if (MONTHLY_RUN_TYPE.equals(runType)
                && existingBatchId(periodId, divisionId, runType) != null) {
            issues.add("A monthly batch already exists. Open the existing batch.");
        }
        List<Component> components = loadActiveComponents();
        if (components.isEmpty()) issues.add("No active salary components are configured.");
        List<EmployeeRef> employees = loadEmployeesWithValues(
                divisionId, period.startDate(), periodId, runType);
        if (employees.isEmpty() && MONTHLY_RUN_TYPE.equals(runType)) {
            issues.add("No eligible employees have salary inputs for this period.");
        }
        var values = loadEffectiveValues(employees, period.startDate());
        List<PayrollGenerationReadinessResponse.Employee> rows = new ArrayList<>();
        for (EmployeeRef employee : employees) {
            var explicit = values.getOrDefault(employee.id(), Map.of()).entrySet().stream()
                    .collect(java.util.stream.Collectors.toMap(Map.Entry::getKey,
                            entry -> entry.getValue().amount()));
            var result = resolveCalculation(components, employee.basicPay(), explicit,
                    employee.hrmsId() + " (" + employee.name() + ")");
            rows.add(new PayrollGenerationReadinessResponse.Employee(employee.id(),
                    employee.employeeCode(), employee.hrmsId(), employee.name(), result.issues()));
        }
        long affected = rows.stream().filter(row -> !row.issues().isEmpty()).count();
        return new PayrollGenerationReadinessResponse(periodId, divisionId, runType,
                issues.isEmpty() && affected == 0, rows.size(), affected,
                List.copyOf(issues), List.copyOf(rows));
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            rollbackFor = Exception.class
    )
    public PayrollBatchResponse generate(PayrollGenerateRequest request) {
        rlsContext.setCurrentUser();

        if (request == null || request.periodId() == null
                || request.divisionId() == null) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "periodId and divisionId are required."
            );
        }

        long periodId = request.periodId();
        long divisionId = request.divisionId();
        String runType = normalizeRunType(request.runType());

        Period period = requireOpenPeriod(periodId);
        Division division = requireDivision(divisionId);

        if (period.organizationId() != division.organizationId()) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "The selected division does not belong to the payroll "
                            + "period's organization."
            );
        }

        if (!canAccessDivision(divisionId)) {
            throw new ResponseStatusException(
                    HttpStatus.FORBIDDEN,
                    "You do not have access to division " + divisionId + "."
            );
        }

        int runNo = 1;

        if (MONTHLY_RUN_TYPE.equals(runType)) {
            Long existing = existingBatchId(periodId, divisionId, runType);

            if (existing != null) {
                throw new ResponseStatusException(
                        HttpStatus.CONFLICT,
                        "A " + runType + " batch already exists for this period and "
                                + "division (batch " + existing + "). Duplicate "
                                + "batches are not allowed."
                );
            }
        } else {
            runNo = nextRunNo(periodId, divisionId, runType);
        }

        List<Component> components = loadActiveComponents();

        if (components.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "No active salary components are configured."
            );
        }

        List<EmployeeRef> employees = loadEmployeesWithValues(
                divisionId, period.startDate(), periodId, runType
        );

        // A supplementary run starts empty and is filled by audited transfers, so
        // refusing to create one because nobody is left would defeat the point.
        if (employees.isEmpty() && !SUPPLEMENTARY_RUN_TYPE.equals(runType)) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "No employees with salary values were found in division "
                            + divisionId + ". Held employees reach a supplementary "
                            + "run by transfer, not by generation."
            );
        }

        Map<Long, Map<Long, SourceValue>> values = loadEffectiveValues(
                employees, period.startDate()
        );

        long actorId = currentUserId();

        long batchId = insertBatch(
                periodId, division, runType, runNo, actorId
        );

        Calculation result = calculateBatch(batchId, period, employees, components, values);
        BigDecimal grossTotal = result.gross();
        BigDecimal deductionTotal = result.deductions();
        BigDecimal netTotal = grossTotal.subtract(deductionTotal);
        int employeeCount = employees.size();
        List<PayrollBatchResponse.EmployeeTotals> totals = result.totals();

        audit(batchId, division.wingId(), divisionId, grossTotal,
                deductionTotal, netTotal, employeeCount);

        return new PayrollBatchResponse(
                batchId,
                periodId,
                period.label(),
                divisionId,
                division.name(),
                "",
                runType,
                1,
                "DRAFT",
                actorId,
                null,
                employeeCount,
                grossTotal,
                deductionTotal,
                netTotal,
                null,
                null,
                totals,
                "DRAFT batch generated with " + employeeCount + " employees.",
                1L
        );
    }

    private record Calculation(BigDecimal gross, BigDecimal deductions,
            List<PayrollBatchResponse.EmployeeTotals> totals) {}

    private Calculation calculateBatch(long batchId, Period period, List<EmployeeRef> employees,
            List<Component> components, Map<Long, Map<Long, SourceValue>> values) {
        BigDecimal grossTotal = BigDecimal.ZERO;
        BigDecimal deductionTotal = BigDecimal.ZERO;
        int employeeCount = 0;
        List<PayrollBatchResponse.EmployeeTotals> totals = new ArrayList<>();

        for (EmployeeRef employee : employees) {
            Map<Long, BigDecimal> amounts = resolveAmounts(
                    components,
                    employee.basicPay(),
                    values.getOrDefault(employee.id(), Map.of()).entrySet().stream()
                            .collect(java.util.stream.Collectors.toMap(Map.Entry::getKey, entry -> entry.getValue().amount())),
                    employee.hrmsId() + " (" + employee.name() + ")"
            );

            BigDecimal gross = BigDecimal.ZERO;
            BigDecimal deductions = BigDecimal.ZERO;
            List<Object[]> lineRows = new ArrayList<>();

            long transactionId = insertTransaction(batchId, employee);

            for (Component component : components) {
                BigDecimal amount = amounts.getOrDefault(
                        component.id(), BigDecimal.ZERO
                );

                if ("EARNING".equals(component.category())) {
                    gross = gross.add(amount);
                } else {
                    deductions = deductions.add(amount);
                }

                lineRows.add(new Object[]{
                        transactionId,
                        component.id(),
                        component.code(),
                        component.name(),
                        component.category(), amount,
                        values.getOrDefault(employee.id(), Map.of()).containsKey(component.id())
                                ? values.get(employee.id()).get(component.id()).sourceDetails() : null,
                        component.calculationType(), component.rate(), component.baseCode(), employee.basicPay(),
                        "PERCENTAGE".equals(component.calculationType()) ? "HALF_UP whole rupees" : "Not applicable",
                        java.sql.Date.valueOf(period.startDate())
                });
            }

            BigDecimal net = gross.subtract(deductions);

            if (net.signum() < 0) {
                throw new ResponseStatusException(
                        HttpStatus.CONFLICT,
                        "Deductions exceed gross pay for " + employee.hrmsId()
                                + " (" + employee.name() + "): gross "
                                + gross + ", deductions " + deductions
                                + ". Check the imported amounts for this employee."
                );
            }

            jdbcTemplate.update(
                    """
                    UPDATE public.salary_transactions
                    SET gross_salary = ?, total_deductions = ?, net_salary = ?
                    WHERE id = ?
                    """,
                    gross, deductions, net, transactionId
            );

            jdbcTemplate.batchUpdate(
                    """
                    INSERT INTO public.salary_transaction_lines (
                        salary_transaction_id, salary_component_id,
                        component_code_snapshot, component_name_snapshot,
                        category_snapshot, amount, source_details
                    )
                    VALUES (?, ?, ?, ?, ?, ?, COALESCE(?::jsonb,
                        jsonb_build_object('kind','CALCULATED','calculationType',?::text,'rate',?::numeric,
                            'base',?::text,'basicPay',?::numeric,'rounding',?::text,'effectiveOn',?::date)))
                    """,
                    lineRows
            );

            grossTotal = grossTotal.add(gross);
            deductionTotal = deductionTotal.add(deductions);
            employeeCount++;
            totals.add(new PayrollBatchResponse.EmployeeTotals(
                    employee.id(),
                    employee.hrmsId(),
                    employee.name(),
                    gross,
                    deductions,
                    net,
                    lineRows.size()
            ));
        }

        BigDecimal netTotal = grossTotal.subtract(deductionTotal);

        jdbcTemplate.update(
                """
                UPDATE public.payroll_batches
                SET employee_count = ?, gross_total = ?, deduction_total = ?,
                    net_total = ?
                WHERE id = ?
                """,
                employeeCount, grossTotal, deductionTotal, netTotal, batchId
        );

        return new Calculation(grossTotal, deductionTotal, totals);
    }

    @Transactional(transactionManager = "dataSourceTransactionManager", rollbackFor = Exception.class)
    public PayrollBatchDetailResponse recalculate(long batchId, PayrollRecalculateRequest request) {
        rlsContext.setCurrentUser();
        if (request == null || !Boolean.TRUE.equals(request.confirmed()) || request.version() == null
                || request.reason() == null || request.reason().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Confirm replacement and supply the reviewed version and a recalculation reason.");
        }
        var rows = jdbcTemplate.query("""
                SELECT id, period_id, division_id, version, status, run_type, maker_id
                FROM public.payroll_batches WHERE id = ? FOR UPDATE
                """, (rs, n) -> new Object[]{rs.getLong("period_id"), rs.getLong("division_id"),
                        rs.getLong("version"), rs.getString("status"), rs.getString("run_type"),
                        rs.getObject("maker_id", Long.class)}, batchId);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Batch not found in your scope.");
        Object[] row = rows.getFirst();
        if (!Long.valueOf(currentUserId()).equals(row[5])) throw new ResponseStatusException(HttpStatus.FORBIDDEN,
                "Only the batch maker can replace the draft calculation from salary sources.");
        if (!"DRAFT".equals(row[3]) || !MONTHLY_RUN_TYPE.equals(row[4])) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Only a calculated DRAFT monthly batch can be recalculated from salary sources.");
        }
        if (!request.version().equals(row[2])) throw new ResponseStatusException(HttpStatus.CONFLICT, "Batch changed. Refresh before recalculating.");
        long periodId = (Long) row[0];
        long divisionId = (Long) row[1];
        Period period = requireOpenPeriod(periodId);
        Division division = requireDivision(divisionId);
        if (!canAccessDivision(divisionId) || period.organizationId() != division.organizationId()) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Batch is outside the authorized payroll scope.");
        }
        Integer protectedRows = jdbcTemplate.queryForObject("""
                SELECT count(*) FROM public.salary_transactions
                WHERE payroll_batch_id = ? AND status NOT IN ('CALCULATED', 'VERIFIED')
                """, Integer.class, batchId);
        if (protectedRows != null && protectedRows > 0) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "Resolve held or transferred rows before recalculating; their workflow cannot be replaced.");
        String previous = jdbcTemplate.queryForObject("""
                SELECT jsonb_build_object('batch', to_jsonb(b))::text
                FROM public.payroll_batches b WHERE b.id = ?
                """, String.class, batchId);
        List<Component> components = loadActiveComponents();
        List<EmployeeRef> employees = loadEmployeesWithValues(divisionId, period.startDate(), periodId, MONTHLY_RUN_TYPE);
        if (components.isEmpty() || employees.isEmpty()) throw new ResponseStatusException(HttpStatus.CONFLICT,
                "No active components or eligible employees with salary sources remain.");
        var values = loadEffectiveValues(employees, period.startDate());
        jdbcTemplate.queryForObject("SELECT app.reset_draft_payroll(?, ?, ?)", Integer.class,
                batchId, request.version(), request.reason().trim());
        Calculation result = calculateBatch(batchId, period, employees, components, values);
        jdbcTemplate.queryForObject("""
                SELECT app.write_audit_log('PAYROLL_RECALCULATE','PAYROLL_BATCH',?::varchar,
                    ?::bigint,?::bigint,?::jsonb,jsonb_build_object('gross',?::numeric,'deductions',?::numeric,
                    'employees',?::integer),?::text,NULL::uuid)
                """, Long.class, String.valueOf(batchId), division.wingId(), divisionId, previous,
                result.gross(), result.deductions(), employees.size(), request.reason().trim());
        return getBatchSummary(batchId);
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public List<PayrollBatchResponse> listBatches(Long periodId) {
        rlsContext.setCurrentUser();

        String sql = """
                SELECT b.id, b.period_id, p.period_year, p.period_month,
                       b.division_id, d.name AS division_name, w.name AS wing_name,
                       b.run_type, b.run_no, b.status, b.maker_id, b.checker_id,
                       b.employee_count,
                       b.gross_total, b.deduction_total, b.net_total,
                       b.created_at, b.submitted_at,
                       b.version
                FROM public.payroll_batches b
                JOIN public.payroll_periods p ON p.id = b.period_id
                LEFT JOIN public.divisions d ON d.id = b.division_id
                LEFT JOIN public.wings w ON w.id = b.wing_id
                """;

        List<PayrollBatchResponse> rows = new ArrayList<>();

        var callback = (org.springframework.jdbc.core.RowMapper<PayrollBatchResponse>)
                (rs, rowNum) -> new PayrollBatchResponse(
                        rs.getLong("id"),
                        rs.getLong("period_id"),
                        periodLabel(rs.getInt("period_year"),
                                rs.getInt("period_month")),
                        rs.getLong("division_id"),
                        rs.getString("division_name"),
                        rs.getString("wing_name"),
                        rs.getString("run_type"),
                        rs.getInt("run_no"),
                        rs.getString("status"),
                        rs.getObject("maker_id", Long.class),
                        rs.getObject("checker_id", Long.class),
                        rs.getInt("employee_count"),
                        rs.getBigDecimal("gross_total"),
                        rs.getBigDecimal("deduction_total"),
                        rs.getBigDecimal("net_total"),
                        rs.getObject("created_at", OffsetDateTime.class),
                        rs.getObject("submitted_at", OffsetDateTime.class),
                        List.of(),
                        null,
                        rs.getLong("version")
                );

        if (periodId == null) {
            rows.addAll(jdbcTemplate.query(sql + " ORDER BY b.id", callback));
        } else {
            rows.addAll(jdbcTemplate.query(
                    sql + " WHERE b.period_id = ? ORDER BY b.id",
                    callback, periodId
            ));
        }

        return rows;
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public PayrollBatchDetailResponse getBatch(long batchId) {
        return getBatchDetail(batchId, true);
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public PayrollBatchDetailResponse getBatchSummary(long batchId) {
        return getBatchDetail(batchId, false);
    }

    private PayrollBatchDetailResponse getBatchDetail(
            long batchId,
            boolean includeTransactions
    ) {
        rlsContext.setCurrentUser();

        List<PayrollBatchDetailResponse> headers = jdbcTemplate.query(
                """
                SELECT b.id, p.period_year, p.period_month, b.division_id,
                       COALESCE(b.division_name_snapshot, d.name)
                           AS division_name,
                       b.run_type, b.run_no, b.status,
                       b.maker_id, b.checker_id,
                       b.employee_count, b.gross_total, b.deduction_total,
                       b.net_total, b.version,
                       w.name AS wing_name,
                       b.created_at, b.submitted_at, b.finalized_at,
                       mu.display_name AS maker_name,
                       cu.display_name AS checker_name,
                       submission.user_id AS submitted_by,
                       COALESCE(su.display_name, submission.username) AS submitted_by_name
                FROM public.payroll_batches b
                JOIN public.payroll_periods p ON p.id = b.period_id
                LEFT JOIN public.divisions d ON d.id = b.division_id
                LEFT JOIN public.wings w ON w.id = b.wing_id
                LEFT JOIN public.users mu ON mu.id = b.maker_id
                LEFT JOIN public.users cu ON cu.id = b.checker_id
                LEFT JOIN LATERAL (
                    SELECT a.user_id, a.username FROM public.audit_logs a
                    WHERE a.entity_type = 'PAYROLL_BATCH'
                      AND a.entity_id = b.id::varchar AND a.action = 'PAYROLL_SUBMIT'
                    ORDER BY a.id DESC LIMIT 1
                ) submission ON true
                LEFT JOIN public.users su ON su.id = submission.user_id
                WHERE b.id = ?
                """,
                (rs, rowNum) -> new PayrollBatchDetailResponse(
                        rs.getLong("id"),
                        periodLabel(rs.getInt("period_year"),
                                rs.getInt("period_month")),
                        rs.getLong("division_id"),
                        rs.getString("division_name"),
                        rs.getString("run_type"),
                        rs.getInt("run_no"),
                        rs.getString("status"),
                        rs.getObject("maker_id", Long.class),
                        rs.getObject("checker_id", Long.class),
                        rs.getInt("employee_count"),
                        rs.getBigDecimal("gross_total"),
                        rs.getBigDecimal("deduction_total"),
                        rs.getBigDecimal("net_total"),
                        new ArrayList<>(),
                        rs.getLong("version"),
                        rs.getString("wing_name"),
                        rs.getObject("created_at", OffsetDateTime.class),
                        rs.getObject("submitted_at", OffsetDateTime.class),
                        rs.getString("maker_name"),
                        rs.getString("checker_name"),
                        rs.getObject("finalized_at", OffsetDateTime.class),
                        rs.getObject("submitted_by", Long.class),
                        rs.getString("submitted_by_name")
                ),
                batchId
        );

        if (headers.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Payroll batch not found or not accessible."
            );
        }

        if (!includeTransactions) {
            return headers.get(0);
        }

        List<PayrollBatchDetailResponse> result = new ArrayList<>();

        for (PayrollBatchDetailResponse header : headers) {
            List<PayrollBatchDetailResponse.TransactionDetail> transactions =
                    jdbcTemplate.query(
                            """
                            SELECT id, hrms_id_snapshot, name_snapshot,
                                   gross_salary, total_deductions, net_salary,
                                   status, hold_reason, held_at
                            FROM public.salary_transactions
                            WHERE payroll_batch_id = ?
                            ORDER BY hrms_id_snapshot
                            """,
                            (rs, rowNum) -> new PayrollBatchDetailResponse
                                    .TransactionDetail(
                                    rs.getLong("id"),
                                    rs.getString("hrms_id_snapshot"),
                                    rs.getString("name_snapshot"),
                                    rs.getBigDecimal("gross_salary"),
                                    rs.getBigDecimal("total_deductions"),
                                    rs.getBigDecimal("net_salary"),
                                    rs.getString("status"),
                                    rs.getString("hold_reason"),
                                    rs.getObject("held_at", OffsetDateTime.class),
                                    new ArrayList<>()
                            ),
                            batchId
                    );

            List<PayrollBatchDetailResponse.TransactionDetail> withLines =
                    new ArrayList<>();

            for (var transaction : transactions) {
                withLines.add(new PayrollBatchDetailResponse.TransactionDetail(
                        transaction.transactionId(),
                        transaction.hrmsId(),
                        transaction.name(),
                        transaction.gross(),
                        transaction.deductions(),
                        transaction.net(),
                        transaction.status(),
                        transaction.holdReason(),
                        transaction.heldAt(),
                        transactionLines(transaction.transactionId())
                ));
            }

            result.add(new PayrollBatchDetailResponse(
                    header.batchId(),
                    header.periodLabel(),
                    header.divisionId(),
                    header.divisionName(),
                    header.runType(),
                    header.runNo(),
                    header.status(),
                    header.makerId(),
                    header.checkerId(),
                    header.employeeCount(),
                    header.grossTotal(),
                    header.deductionTotal(),
                    header.netTotal(),
                    withLines,
                    header.version(),
                    header.wingName(),
                    header.createdAt(),
                    header.submittedAt(),
                    header.makerName(),
                    header.checkerName(),
                    header.finalizedAt(),
                    header.submittedBy(),
                    header.submittedByName()
            ));
        }

        return result.get(0);
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public PayrollTransactionPageResponse getTransactionPage(
            long batchId,
            int page,
            int size,
            String search,
            String hrmsId
    ) {
        rlsContext.setCurrentUser();

        if (page < 1 || size < 1 || size > 100) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "Page must be at least 1 and size must be between 1 and 100."
            );
        }

        String normalizedSearch = normalizeFilter(search, "search");
        String normalizedHrmsId = normalizeFilter(hrmsId, "hrmsId");
        StringBuilder where = new StringBuilder(
                " WHERE st.payroll_batch_id = ?"
        );
        List<Object> arguments = new ArrayList<>();
        arguments.add(batchId);

        if (normalizedSearch != null) {
            where.append("""
                     AND (
                         LOWER(st.hrms_id_snapshot) LIKE LOWER(?)
                         OR LOWER(st.name_snapshot) LIKE LOWER(?)
                     )
                    """);
            String pattern = "%" + normalizedSearch + "%";
            arguments.add(pattern);
            arguments.add(pattern);
        }
        if (normalizedHrmsId != null) {
            where.append(" AND st.hrms_id_snapshot LIKE ?");
            arguments.add("%" + normalizedHrmsId + "%");
        }

        Long total = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM public.salary_transactions st" + where,
                Long.class,
                arguments.toArray()
        );

        List<Object> pageArguments = new ArrayList<>(arguments);
        pageArguments.add(size);
        pageArguments.add((long) (page - 1) * size);
        List<PayrollBatchDetailResponse.TransactionDetail> items =
                jdbcTemplate.query(
                        """
                        SELECT st.id, st.hrms_id_snapshot, st.name_snapshot,
                               st.gross_salary, st.total_deductions,
                               st.net_salary, st.status,
                               st.hold_reason, st.held_at
                        FROM public.salary_transactions st
                        """ + where + """
                         ORDER BY st.hrms_id_snapshot, st.id
                        LIMIT ? OFFSET ?
                        """,
                        (rs, rowNum) -> new PayrollBatchDetailResponse
                                .TransactionDetail(
                                rs.getLong("id"),
                                rs.getString("hrms_id_snapshot"),
                                rs.getString("name_snapshot"),
                                rs.getBigDecimal("gross_salary"),
                                rs.getBigDecimal("total_deductions"),
                                rs.getBigDecimal("net_salary"),
                                rs.getString("status"),
rs.getString("hold_reason"),
rs.getObject("held_at", java.time.OffsetDateTime.class),
                                List.of()
                        ),
                        pageArguments.toArray()
                );

        long totalElements = total == null ? 0 : total;
        int totalPages = (int) Math.ceil((double) totalElements / size);

        return new PayrollTransactionPageResponse(
                page, size, totalElements, totalPages, items
        );
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public PayrollBatchDetailResponse.TransactionDetail getTransactionDetail(
            long batchId,
            long transactionId
    ) {
        rlsContext.setCurrentUser();

        List<PayrollBatchDetailResponse.TransactionDetail> transactions =
                jdbcTemplate.query(
                        """
                        SELECT st.id, st.hrms_id_snapshot, st.name_snapshot,
                               st.gross_salary, st.total_deductions,
                               st.net_salary, st.status, st.hold_reason, st.held_at
                        FROM public.salary_transactions st
                        WHERE st.payroll_batch_id = ? AND st.id = ?
                        """,
                        (rs, rowNum) -> new PayrollBatchDetailResponse
                                .TransactionDetail(
                                rs.getLong("id"),
                                rs.getString("hrms_id_snapshot"),
                                rs.getString("name_snapshot"),
                                rs.getBigDecimal("gross_salary"),
                                rs.getBigDecimal("total_deductions"),
                                rs.getBigDecimal("net_salary"),
                                rs.getString("status"),
                                rs.getString("hold_reason"),
                                rs.getObject("held_at", OffsetDateTime.class),
                                new ArrayList<>()
                        ),
                        batchId,
                        transactionId
                );

        if (transactions.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Salary transaction not found or not accessible."
            );
        }

        PayrollBatchDetailResponse.TransactionDetail transaction =
                transactions.get(0);
        return new PayrollBatchDetailResponse.TransactionDetail(
                transaction.transactionId(),
                transaction.hrmsId(),
                transaction.name(),
                transaction.gross(),
                transaction.deductions(),
                transaction.net(),
                transaction.status(),
                transaction.holdReason(),
                transaction.heldAt(),
                transactionLines(transaction.transactionId())
        );
    }

    private List<PayrollBatchDetailResponse.Line> transactionLines(
            long transactionId
    ) {
        return jdbcTemplate.query(
                """
                SELECT salary_component_id, component_code_snapshot,
                       component_name_snapshot, category_snapshot, amount, source_details
                FROM public.salary_transaction_lines
                WHERE salary_transaction_id = ?
                ORDER BY category_snapshot DESC, component_code_snapshot
                """,
                (rs, rowNum) -> new PayrollBatchDetailResponse.Line(
                        rs.getLong("salary_component_id"),
                        rs.getString("component_code_snapshot"),
                        rs.getString("component_name_snapshot"),
                        rs.getString("category_snapshot"),
                        rs.getBigDecimal("amount"), rs.getString("source_details")
                ),
                transactionId
        );
    }

    private static String normalizeFilter(String value, String field) {
        if (value == null || value.isBlank()) {
            return null;
        }

        String normalized = value.trim();
        if (normalized.length() > 100) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    field + " must not exceed 100 characters."
            );
        }

        return normalized;
    }

    private long insertBatch(
            long periodId,
            Division division,
            String runType,
            int runNo,
            long actorId
    ) {
        Long batchId;

        try {
            batchId = jdbcTemplate.queryForObject(
                    """
                    INSERT INTO public.payroll_batches (
                        period_id, wing_id, division_id, run_type, run_no,
                        status, maker_id, division_name_snapshot
                    )
                    VALUES (?, ?, ?, ?, ?, 'DRAFT', ?, ?)
                    RETURNING id
                    """,
                    Long.class,
                    periodId,
                    division.wingId(),
                    division.id(),
                    runType,
                    runNo,
                    actorId,
                    division.name()
            );
        } catch (DataIntegrityViolationException ex) {
            // Another run created the same period/division/run_type batch
            // between the duplicate check and this insert.
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "A " + runType + " batch already exists for this period "
                            + "and division. Duplicate batches are not allowed."
            );
        }

        if (batchId == null) {
            throw new ResponseStatusException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "Unable to create the payroll batch."
            );
        }

        return batchId;
    }

    private long insertTransaction(long batchId, EmployeeRef employee) {
        Long transactionId = jdbcTemplate.queryForObject(
                """
                INSERT INTO public.salary_transactions (
                    payroll_batch_id, employee_id,
                    employee_code_snapshot, hrms_id_snapshot, name_snapshot,
                    wing_id_snapshot, division_id_snapshot,
                    designation_id_snapshot, grade_id_snapshot,
                    gross_salary, total_deductions, net_salary, status
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 'CALCULATED')
                RETURNING id
                """,
                Long.class,
                batchId,
                employee.id(),
                employee.employeeCode(),
                employee.hrmsId(),
                employee.name(),
                employee.wingId(),
                employee.divisionId(),
                employee.designationId(),
                employee.gradeId()
        );

        if (transactionId == null) {
            throw new ResponseStatusException(
                    HttpStatus.INTERNAL_SERVER_ERROR,
                    "Unable to create a salary transaction."
            );
        }

        return transactionId;
    }

    private Period requireOpenPeriod(long periodId) {
        List<Period> periods = jdbcTemplate.query(
                """
                SELECT id, organization_id, period_year, period_month,
                       period_start, status
                FROM public.payroll_periods
                WHERE id = ?
                """,
                (rs, rowNum) -> new Period(
                        rs.getLong("id"),
                        rs.getLong("organization_id"),
                        rs.getInt("period_year"),
                        rs.getInt("period_month"),
                        rs.getDate("period_start").toLocalDate(),
                        rs.getString("status")
                ),
                periodId
        );

        if (periods.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Payroll period not found."
            );
        }

        Period period = periods.get(0);

        if (!"OPEN".equals(period.status())) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Payroll period is " + period.status()
                            + "; only OPEN periods can be processed."
            );
        }

        return period;
    }

    private Division requireDivision(long divisionId) {
        List<Division> divisions = jdbcTemplate.query(
                """
                SELECT d.id, d.wing_id, d.name, w.organization_id
                FROM public.divisions d
                JOIN public.wings w ON w.id = d.wing_id
                WHERE d.id = ?
                """,
                (rs, rowNum) -> new Division(
                        rs.getLong("id"),
                        rs.getObject("wing_id", Long.class),
                        rs.getString("name"),
                        rs.getLong("organization_id")
                ),
                divisionId
        );

        if (divisions.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Division not found."
            );
        }

        return divisions.get(0);
    }

    private boolean canAccessDivision(long divisionId) {
        Boolean allowed = jdbcTemplate.queryForObject(
                "SELECT app.can_access_division(?)",
                Boolean.class,
                divisionId
        );

        return Boolean.TRUE.equals(allowed);
    }

    /**
     * Moves one held row into the open supplementary run for the same period
     * and division.
     *
     * <p>The source batch is never recalculated. A held row was already excluded
     * from its totals, so moving it cannot change a finalized batch's figures.
     * The row is marked TRANSFERRED with its destination so it cannot be paid
     * twice, and the move is written to the audit log.
     */
    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            rollbackFor = Exception.class
    )
    public PayrollBatchDetailResponse transferToSupplementary(
            long sourceBatchId,
            long transactionId
    ) {
        rlsContext.setCurrentUser();

        SourceRow row = requireTransaction(sourceBatchId, transactionId);

        if (!"ON_HOLD".equals(row.status())) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Only a row that is on hold can be moved to a supplementary "
                            + "run. This row is " + row.status() + "."
            );
        }

        Long targetBatchId = openSupplementaryBatchId(
                row.periodId(),
                row.divisionId()
        );

        if (targetBatchId == null) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "No open supplementary run exists for this period and "
                            + "division. Create one before moving held rows."
            );
        }

        if (targetBatchId == sourceBatchId) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "That row is already in this supplementary run."
            );
        }

        Long newTransactionId = jdbcTemplate.queryForObject(
                """
                INSERT INTO public.salary_transactions (
                    payroll_batch_id, employee_id,
                    employee_code_snapshot, hrms_id_snapshot, name_snapshot,
                    wing_id_snapshot, division_id_snapshot,
                    designation_id_snapshot, grade_id_snapshot,
                    gross_salary, total_deductions, net_salary, status
                )
                SELECT ?, employee_id, employee_code_snapshot, hrms_id_snapshot,
                       name_snapshot, wing_id_snapshot, division_id_snapshot,
                       designation_id_snapshot, grade_id_snapshot,
                       gross_salary, total_deductions, net_salary, 'CALCULATED'
                FROM public.salary_transactions
                WHERE id = ?
                RETURNING id
                """,
                Long.class,
                targetBatchId,
                transactionId
        );

        if (newTransactionId == null) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "The held row could not be copied into the supplementary run."
            );
        }

        jdbcTemplate.update(
                """
                INSERT INTO public.salary_transaction_lines (
                    salary_transaction_id, salary_component_id,
                    component_code_snapshot, component_name_snapshot,
                    category_snapshot, rule_version, amount, calculation_basis, source_details
                )
                SELECT ?, salary_component_id, component_code_snapshot,
                       component_name_snapshot, category_snapshot,
                       rule_version, amount, calculation_basis, source_details
                FROM public.salary_transaction_lines
                WHERE salary_transaction_id = ?
                """,
                newTransactionId,
                transactionId
        );

        jdbcTemplate.update(
                """
                UPDATE public.salary_transactions
                SET status = 'TRANSFERRED',
                    transferred_to_batch_id = ?,
                    transferred_at = now()
                WHERE id = ? AND status = 'ON_HOLD'
                """,
                targetBatchId,
                transactionId
        );

        recomputeBatchTotals(targetBatchId);

        long actorId = currentUserId();

        jdbcTemplate.queryForObject(
                """
                SELECT app.write_audit_log(
                    ?, 'PAYROLL_BATCH', ?::varchar,
                    ?::bigint, ?::bigint,
                    jsonb_build_object('status', ?::text),
                    jsonb_build_object('status', ?::text),
                    ?, NULL::uuid
                )
                """,
                Long.class,
                "PAYROLL_TRANSFER",
                String.valueOf(sourceBatchId),
                null,
                null,
                "ON_HOLD",
                "TRANSFERRED",
                "transaction " + transactionId + " moved to supplementary "
                        + "batch " + targetBatchId + " by user " + actorId
        );

        return getBatch(targetBatchId);
    }

    /**
     * Recalculates one batch's stored totals from its rows. Held rows are
     * skipped, so a batch that still has rows on hold reports only what it will
     * actually pay.
     */
    private void recomputeBatchTotals(long batchId) {
        jdbcTemplate.update(
                """
                UPDATE public.payroll_batches b
                SET gross_total = agg.gross,
                    deduction_total = agg.deductions,
                    net_total = agg.gross - agg.deductions,
                    employee_count = agg.employees
                FROM (
                    SELECT COALESCE(SUM(gross_salary), 0) AS gross,
                           COALESCE(SUM(total_deductions), 0) AS deductions,
                           count(*)::int AS employees
                    FROM public.salary_transactions
                    WHERE payroll_batch_id = ?
                      AND status <> 'ON_HOLD'
                      AND status <> 'TRANSFERRED'
                ) agg
                WHERE b.id = ?
                """,
                batchId,
                batchId
        );
    }

    private SourceRow requireTransaction(long batchId, long transactionId) {
        List<SourceRow> rows = jdbcTemplate.query(
                """
                SELECT st.id, st.status, st.payroll_batch_id,
                       b.period_id, st.division_id_snapshot
                FROM public.salary_transactions st
                JOIN public.payroll_batches b ON b.id = st.payroll_batch_id
                WHERE st.id = ? AND st.payroll_batch_id = ?
                """,
                (rs, rowNum) -> new SourceRow(
                        rs.getLong("id"),
                        rs.getString("status"),
                        rs.getLong("period_id"),
                        rs.getObject("division_id_snapshot", Long.class)
                ),
                transactionId,
                batchId
        );

        if (rows.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Salary row " + transactionId + " does not belong to batch "
                            + batchId + "."
            );
        }

        return rows.get(0);
    }

    private record SourceRow(
            long id,
            String status,
            long periodId,
            Long divisionId
    ) {
    }

    private Long openSupplementaryBatchId(long periodId, Long divisionId) {
        if (divisionId == null) {
            return null;
        }

        List<Long> ids = jdbcTemplate.query(
                """
                SELECT id FROM public.payroll_batches
                WHERE period_id = ? AND division_id = ?
                  AND run_type = ?
                  AND status IN ('DRAFT', 'REJECTED', 'REOPENED')
                ORDER BY run_no DESC
                """,
                (rs, rowNum) -> rs.getLong("id"),
                periodId,
                divisionId,
                SUPPLEMENTARY_RUN_TYPE
        );

        return ids.isEmpty() ? null : ids.get(0);
    }

    /**
     * Next sequential run number for a repeatable run type. Supplementary runs
     * are numbered 1, 2, 3 ... per period and division; the monthly run is
     * always run 1.
     */
    private int nextRunNo(long periodId, long divisionId, String runType) {
        Integer current = jdbcTemplate.queryForObject(
                """
                SELECT COALESCE(MAX(run_no), 0) FROM public.payroll_batches
                WHERE period_id = ? AND division_id = ? AND run_type = ?
                """,
                Integer.class,
                periodId,
                divisionId,
                runType
        );

        return (current == null ? 0 : current) + 1;
    }

    private Long existingBatchId(
            long periodId,
            long divisionId,
            String runType
    ) {
        List<Long> ids = jdbcTemplate.query(
                """
                SELECT id FROM public.payroll_batches
                WHERE period_id = ? AND division_id = ? AND run_type = ?
                """,
                (rs, rowNum) -> rs.getLong("id"),
                periodId,
                divisionId,
                runType
        );

        return ids.isEmpty() ? null : ids.get(0);
    }

    private List<Component> loadActiveComponents() {
        return jdbcTemplate.query(
                """
                SELECT id, component_code, component_name, category,
                       calculation_type, rate, base_code
                FROM public.salary_components
                WHERE status = 'ACTIVE'
                  AND category <> 'SUMMARY_TOTAL'
                ORDER BY category, component_code
                """,
                (rs, rowNum) -> new Component(
                        rs.getLong("id"),
                        rs.getString("component_code"),
                        rs.getString("component_name"),
                        rs.getString("category"),
                        rs.getString("calculation_type"),
                        rs.getBigDecimal("rate"),
                        rs.getString("base_code")
                )
        );
    }

    /**
     * Active employees in a division who have salary values on the run date.
     *
     * <p>An employee whose row is ON_HOLD in another batch of the same period
     * and division is skipped. They reach a supplementary run only through an
     * explicit, audited transfer, so generating a supplementary run can never
     * silently pay somebody the regular run is still holding back.
     */
    private List<EmployeeRef> loadEmployeesWithValues(
            long divisionId,
            java.time.LocalDate onDate,
            long periodId,
            String runType
    ) {
        boolean supplementary = SUPPLEMENTARY_RUN_TYPE.equals(runType);

        return jdbcTemplate.query(
                """
                SELECT e.id, e.hrms_id, e.employee_code, e.name,
                       e.division_id, d.wing_id, e.designation_id, e.grade_id,
                       e.basic_pay
                FROM public.employees e
                JOIN public.divisions d ON d.id = e.division_id
                WHERE e.division_id = ?
                  AND e.status = 'ACTIVE'
                  AND (
                      e.basic_pay IS NOT NULL
                      OR EXISTS (
                          SELECT 1 FROM public.employee_salary_values v
                          WHERE v.employee_id = e.id
                            AND v.effective_from <= ?
                            AND (v.effective_to IS NULL OR v.effective_to >= ?)
                      )
                  )
                  AND NOT EXISTS (
                      SELECT 1
                      FROM public.salary_transactions st
                      JOIN public.payroll_batches b ON b.id = st.payroll_batch_id
                      WHERE st.employee_id = e.id
                        AND b.period_id = ?
                        AND st.division_id_snapshot = e.division_id
                        AND (
                            st.status = 'ON_HOLD'
                            OR (? AND st.status <> 'TRANSFERRED'
                                    AND b.run_type = 'MONTHLY')
                        )
                  )
                ORDER BY e.hrms_id
                """,
                (rs, rowNum) -> new EmployeeRef(
                        rs.getLong("id"),
                        rs.getString("hrms_id"),
                        rs.getString("employee_code"),
                        rs.getString("name"),
                        rs.getLong("division_id"),
                        rs.getObject("wing_id", Long.class),
                        rs.getObject("designation_id", Long.class),
                        rs.getObject("grade_id", Long.class),
                        rs.getBigDecimal("basic_pay")
                ),
                divisionId,
                java.sql.Date.valueOf(onDate),
                java.sql.Date.valueOf(onDate),
                periodId,
                supplementary
        );
    }

    /**
     * Loads the explicit per-employee component amounts, keyed by employee and
     * then by component. These are the values an operator or an import supplied;
     * they always win over anything the formula engine would compute.
     */
    /**
     * Resolves the amount of every active component for one employee.
     *
     * <p>Explicit amounts imported or overridden for the employee always win.
     * Where no explicit amount exists, a PERCENTAGE component is computed from
     * its rate and base. Two passes are needed because BASIC_PLUS_DA components
     * read the DA that the first pass produces.
     *
     * <p>Anything that cannot be derived is refused rather than defaulted to
     * zero: a SLAB row with no slab data, or a PERCENTAGE row with no rate or
     * no base. A silent zero on a deduction is a wrong payslip.
     *
     * <p>shortcut: no LOP (leave of absence) pro-ration. There is no LOP field
     * on employees, payroll_batches or employee_salary_values, so a full month
     * is always assumed. Add an lop_days column plus its proration once the
     * business rules for part-month pay are supplied.
     */
    static Map<Long, BigDecimal> resolveAmounts(
            List<Component> components,
            BigDecimal basicPay,
            Map<Long, BigDecimal> explicit,
            String employeeLabel
    ) {
        var result = resolveCalculation(components, basicPay, explicit, employeeLabel);
        if (!result.issues().isEmpty()) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, result.issues().getFirst().message());
        }
        return result.amounts();
    }

    record ResolvedAmounts(Map<Long, BigDecimal> amounts,
            List<PayrollGenerationReadinessResponse.ComponentIssue> issues) {}

    static ResolvedAmounts resolveCalculation(List<Component> components, BigDecimal basicPay,
            Map<Long, BigDecimal> explicit, String employeeLabel) {
        Map<Long, BigDecimal> amounts = new LinkedHashMap<>();
        List<PayrollGenerationReadinessResponse.ComponentIssue> issues = new ArrayList<>();

        for (Component component : components) {
            BigDecimal override = explicit == null ? null : explicit.get(component.id());

            if (override != null) {
                amounts.put(component.id(), override);
            }
        }

        for (Component component : components) {
            if (amounts.containsKey(component.id())
                    || !"PERCENTAGE".equals(component.calculationType())) {
                continue;
            }

            if ("BASIC_PAY".equals(component.baseCode())) {
                try {
                    amounts.put(component.id(), percentage(requireBasic(basicPay, component, employeeLabel), component));
                } catch (ResponseStatusException error) {
                    issues.add(new PayrollGenerationReadinessResponse.ComponentIssue(
                            component.code(), error.getReason()));
                }
            }
        }

        BigDecimal da = BigDecimal.ZERO;
        Component daComponent = findByCode(components, "DA");

        if (daComponent != null) {
            da = amounts.getOrDefault(daComponent.id(), BigDecimal.ZERO);
        }

        for (Component component : components) {
            if (amounts.containsKey(component.id())
                    || !"PERCENTAGE".equals(component.calculationType())) {
                continue;
            }

            if ("BASIC_PLUS_DA".equals(component.baseCode())) {
                try {
                    amounts.put(component.id(), percentage(requireBasic(basicPay, component, employeeLabel).add(da), component));
                } catch (ResponseStatusException error) {
                    issues.add(new PayrollGenerationReadinessResponse.ComponentIssue(
                            component.code(), error.getReason()));
                }
            }
        }

        // Basic pay is a FIXED earning, but its value lives on the employee, not
        // in employee_salary_values. Without this the row contributes zero while
        // DA/HRA are still derived from basicPay, understating gross.
        Component basicComponent = findByCode(components, "BASIC_PAY");

        if (basicComponent != null
                && !amounts.containsKey(basicComponent.id())
                && basicPay != null) {
            amounts.put(basicComponent.id(), basicPay);
        }

        for (Component component : components) {
            if (amounts.containsKey(component.id())) {
                continue;
            }

            if ("FIXED".equals(component.calculationType())) {
                amounts.put(component.id(), BigDecimal.ZERO);
                continue;
            }

            if (issues.stream().noneMatch(issue -> issue.componentCode().equals(component.code()))) {
                issues.add(new PayrollGenerationReadinessResponse.ComponentIssue(component.code(),
                        "Component " + component.code() + " has calculation_type "
                                + component.calculationType()
                                + " but no amount was imported for " + employeeLabel
                                + ", and the payroll engine cannot derive it. "
                                + "Import an explicit amount for this component."));
            }
        }

        return new ResolvedAmounts(amounts, List.copyOf(issues));
    }

    private static Component findByCode(List<Component> components, String code) {
        for (Component component : components) {
            if (code.equals(component.code())) {
                return component;
            }
        }

        return null;
    }

    private static BigDecimal requireBasic(
            BigDecimal basicPay,
            Component component,
            String employeeLabel
    ) {
        if (basicPay == null) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Component " + component.code() + " is a percentage of basic "
                            + "pay, but " + employeeLabel + " has no basic pay. "
                            + "Import an explicit amount for this component."
            );
        }

        return basicPay;
    }

    private static BigDecimal percentage(BigDecimal base, Component component) {
        if (component.rate() == null) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Component " + component.code()
                            + " is PERCENTAGE but has no rate configured."
            );
        }

        // Whole rupees, half-up, matching the Pay Roll Abstract rounding.
        return base.multiply(component.rate()).setScale(0, java.math.RoundingMode.HALF_UP);
    }

    private Map<Long, Map<Long, SourceValue>> loadEffectiveValues(
            List<EmployeeRef> employees,
            java.time.LocalDate onDate
    ) {
        // An empty supplementary run has nobody to load; IN () is not valid SQL.
        if (employees.isEmpty()) {
            return Map.of();
        }

        String placeholders = String.join(",",
                java.util.Collections.nCopies(employees.size(), "?"));

        List<Object> args = new ArrayList<>();

        for (EmployeeRef employee : employees) {
            args.add(employee.id());
        }

        args.add(java.sql.Date.valueOf(onDate));
        args.add(java.sql.Date.valueOf(onDate));

        List<Object[]> rows = jdbcTemplate.query(
                """
                SELECT employee_id, salary_component_id, amount,
                       jsonb_build_object('kind','ENTITLEMENT','valueId',id,'source',source,
                           'effectiveFrom',effective_from,'effectiveTo',effective_to,
                           'importJobId',import_job_id,'sheetId',import_job_sheet_id,
                           'row',import_row_number)::text AS source_details
                FROM public.employee_salary_values
                WHERE employee_id IN (""" + placeholders + """
                )
                  AND effective_from <= ?
                  AND (effective_to IS NULL OR effective_to >= ?)
                ORDER BY employee_id, salary_component_id, effective_from DESC
                """,
                (rs, rowNum) -> new Object[]{
                        rs.getLong("employee_id"),
                        rs.getLong("salary_component_id"),
                        new SourceValue(rs.getBigDecimal("amount"), rs.getString("source_details"))
                },
                args.toArray()
        );

        Map<Long, Map<Long, SourceValue>> values = new LinkedHashMap<>();

        for (Object[] row : rows) {
            long employeeId = ((Number) row[0]).longValue();
            long componentId = ((Number) row[1]).longValue();
            SourceValue amount = (SourceValue) row[2];

            values.computeIfAbsent(employeeId, k -> new LinkedHashMap<>())
                    .putIfAbsent(componentId, amount);
        }

        return values;
    }

    private record SourceValue(BigDecimal amount, String sourceDetails) {}

    private void audit(
            long batchId,
            Long wingId,
            long divisionId,
            BigDecimal gross,
            BigDecimal deductions,
            BigDecimal net,
            int employeeCount
    ) {
        jdbcTemplate.queryForObject(
                """
                SELECT app.write_audit_log(
                    'PAYROLL_BATCH_GENERATE', 'PAYROLL_BATCH', ?::varchar,
                    ?::bigint, ?::bigint,
                    NULL::jsonb,
                    jsonb_build_object(
                        'employees', ?::int,
                        'gross', ?::text,
                        'deductions', ?::text,
                        'net', ?::text
                    ),
                    NULL::text, NULL::uuid
                )
                """,
                Long.class,
                String.valueOf(batchId),
                wingId,
                divisionId,
                employeeCount,
                gross.toPlainString(),
                deductions.toPlainString(),
                net.toPlainString()
        );
    }

    private long currentUserId() {
        Long actor = jdbcTemplate.queryForObject(
                "SELECT app.current_user_id()", Long.class
        );

        if (actor == null) {
            throw new IllegalStateException(
                    "Authenticated database user context is missing."
            );
        }

        return actor;
    }

    static String normalizeRunType(String value) {
        if (value == null || value.isBlank()) {
            return DEFAULT_RUN_TYPE;
        }

        String normalized = value.trim().toUpperCase(java.util.Locale.ROOT);

        if (!SUPPORTED_RUN_TYPES.contains(normalized)) {
            throw new IllegalArgumentException(
                    "Unsupported run type '" + normalized + "'. Supported run "
                            + "types: " + String.join(", ", SUPPORTED_RUN_TYPES) + "."
            );
        }

        return normalized;
    }

    private static String periodLabel(int year, int month) {
        return String.format("%04d-%02d", year, month);
    }

    private record Period(
            long id,
            long organizationId,
            int year,
            int month,
            java.time.LocalDate startDate,
            String status
    ) {
        String label() {
            return periodLabel(year, month);
        }
    }

    private record Division(
            long id,
            Long wingId,
            String name,
            long organizationId
    ) {
    }

    record Component(
            long id,
            String code,
            String name,
            String category,
            String calculationType,
            BigDecimal rate,
            String baseCode
    ) {
    }

    private record EmployeeRef(
            long id,
            String hrmsId,
            String employeeCode,
            String name,
            long divisionId,
            Long wingId,
            Long designationId,
            Long gradeId,
            BigDecimal basicPay
    ) {
    }
}
