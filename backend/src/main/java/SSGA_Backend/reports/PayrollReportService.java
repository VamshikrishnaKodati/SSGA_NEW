package SSGA_Backend.reports;

import java.math.BigDecimal;
import java.util.List;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;

/**
 * Read-only payroll reports (division gross/deduction/net summary and employee
 * salary history) plus a CSV export of the summary.
 *
 * <p>All queries run under PostgreSQL RLS, so the rows a caller sees are
 * automatically limited to their division/employee scope.
 */
@Service
public class PayrollReportService {

    private static final String DIVISION_SUMMARY_SQL = """
            SELECT d.id AS division_id, d.name AS division_name,
                   w.id AS wing_id, w.name AS wing_name,
                   COUNT(DISTINCT t.employee_id) AS employees,
                   COALESCE(SUM(t.gross_salary), 0) AS gross,
                   COALESCE(SUM(t.total_deductions), 0) AS deductions,
                   COALESCE(SUM(t.net_salary), 0) AS net
            FROM public.payroll_batches b
            JOIN public.salary_transactions t ON t.payroll_batch_id = b.id
            JOIN public.divisions d ON d.id = b.division_id
            LEFT JOIN public.wings w ON w.id = b.wing_id
            WHERE b.status = 'FINALIZED'
              AND (?::bigint IS NULL OR b.period_id = ?::bigint)
            GROUP BY d.id, d.name, w.id, w.name
            ORDER BY w.name NULLS FIRST, d.name
            """;

    private final JdbcTemplate jdbcTemplate;
    private final RlsContext rlsContext;

    public PayrollReportService(JdbcTemplate jdbcTemplate, RlsContext rlsContext) {
        this.jdbcTemplate = jdbcTemplate;
        this.rlsContext = rlsContext;
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public List<DivisionSummaryRow> divisionSummary(Long periodId) {
        rlsContext.setCurrentUser();

        return jdbcTemplate.query(
                DIVISION_SUMMARY_SQL,
                (rs, rowNum) -> new DivisionSummaryRow(
                        rs.getLong("division_id"),
                        rs.getString("division_name"),
                        rs.getObject("wing_id", Long.class),
                        rs.getString("wing_name"),
                        rs.getInt("employees"),
                        rs.getBigDecimal("gross"),
                        rs.getBigDecimal("deductions"),
                        rs.getBigDecimal("net")
                ),
                periodId,
                periodId
        );
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public EmployeeSalaryHistoryResponse employeeHistory(long employeeId) {
        rlsContext.setCurrentUser();

        List<EmployeeSalaryHistoryResponse> headers = jdbcTemplate.query(
                """
                SELECT hrms_id, name
                FROM public.employees
                WHERE id = ?
                """,
                (rs, rowNum) -> new EmployeeSalaryHistoryResponse(
                        employeeId,
                        rs.getString("hrms_id"),
                        rs.getString("name"),
                        List.of()
                ),
                employeeId
        );

        if (headers.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Employee not found or not accessible."
            );
        }

        List<EmployeeSalaryHistoryResponse.HistoryRow> rows = jdbcTemplate.query(
                """
                SELECT b.id AS record_id,
                       to_char(make_date(p.period_year::integer,
                                         p.period_month::integer, 1),
                               'YYYY-MM') AS period,
                       'PAYROLL_BATCH'::text AS record_source,
                       b.status AS batch_status,
                       NULL::varchar AS component_code,
                       NULL::varchar AS component_name,
                       NULL::numeric AS amount,
                       NULL::text AS source_status,
                       s.gross_salary AS gross,
                       s.total_deductions AS deductions,
                       s.net_salary AS net
                FROM public.salary_transactions s
                JOIN public.payroll_batches b ON b.id = s.payroll_batch_id
                JOIN public.payroll_periods p ON p.id = b.period_id
                WHERE s.employee_id = ?
                UNION ALL
                SELECT h.id AS record_id,
                       to_char(h.payroll_period, 'YYYY-MM') AS period,
                       'IMPORTED_HISTORY'::text AS record_source,
                       'HISTORICAL_IMPORT'::varchar AS batch_status,
                       h.component_code_snapshot AS component_code,
                       h.component_name_snapshot AS component_name,
                       h.amount,
                       h.source_status,
                       h.gross_salary AS gross,
                       h.total_deductions AS deductions,
                       h.net_salary AS net
                FROM public.payroll_history_records h
                WHERE h.employee_id = ?
                ORDER BY period DESC, record_source, component_code NULLS FIRST,
                         record_id
                """,
                (rs, rowNum) -> new EmployeeSalaryHistoryResponse.HistoryRow(
                        rs.getLong("record_id"),
                        rs.getString("period"),
                        rs.getString("record_source"),
                        rs.getString("batch_status"),
                        rs.getString("component_code"),
                        rs.getString("component_name"),
                        rs.getBigDecimal("amount"),
                        rs.getString("source_status"),
                        rs.getBigDecimal("gross"),
                        rs.getBigDecimal("deductions"),
                        rs.getBigDecimal("net")
                ),
                employeeId,
                employeeId
        );

        return new EmployeeSalaryHistoryResponse(
                employeeId,
                headers.get(0).hrmsId(),
                headers.get(0).name(),
                rows
        );
    }

    public record RevisionRow(long id, String componentCode, String componentName,
            BigDecimal oldAmount, BigDecimal newAmount, String effectiveFrom,
            String reason, String status, String createdAt) { }

    @Transactional(transactionManager = "dataSourceTransactionManager", readOnly = true)
    public List<RevisionRow> employeeRevisions(long employeeId) {
        rlsContext.setCurrentUser();
        var accessible = jdbcTemplate.queryForObject(
                "SELECT count(*) FROM public.employees WHERE id = ?", Long.class, employeeId);
        if (accessible == null || accessible == 0) throw new ResponseStatusException(
                HttpStatus.NOT_FOUND, "Employee not found or not accessible.");
        return jdbcTemplate.query("""
                SELECT r.id, c.component_code, c.component_name, r.old_amount, r.new_amount,
                       r.effective_from::text, r.reason, r.status, r.created_at::text
                FROM public.salary_revisions r
                JOIN public.salary_components c ON c.id = r.salary_component_id
                WHERE r.employee_id = ?
                ORDER BY r.effective_from DESC, r.created_at DESC, r.id DESC
                """, (rs, n) -> new RevisionRow(rs.getLong("id"), rs.getString("component_code"),
                rs.getString("component_name"), rs.getBigDecimal("old_amount"), rs.getBigDecimal("new_amount"),
                rs.getString("effective_from"), rs.getString("reason"), rs.getString("status"),
                rs.getString("created_at")), employeeId);
    }

    @Transactional(transactionManager = "dataSourceTransactionManager")
    public byte[] summaryExport(Long periodId, String scope, String format) {
        var divisions = divisionSummary(periodId);
        for (var row : divisions) ReportExport.audit(jdbcTemplate, row.wingId(), row.divisionId(), "REPORT_EXPORT", scope + "-summary:" + format);
        List<List<?>> rows = new java.util.ArrayList<>();
        if ("wing".equals(scope)) {
            var wings = new java.util.LinkedHashMap<Long, List<DivisionSummaryRow>>();
            for (var row : divisions) wings.computeIfAbsent(row.wingId(), k -> new java.util.ArrayList<>()).add(row);
            for (var group : wings.values()) rows.add(java.util.Arrays.asList(group.get(0).wingName(),
                    group.size(), group.stream().mapToInt(DivisionSummaryRow::employeeCount).sum(),
                    group.stream().map(DivisionSummaryRow::gross).reduce(BigDecimal.ZERO, BigDecimal::add),
                    group.stream().map(DivisionSummaryRow::deductions).reduce(BigDecimal.ZERO, BigDecimal::add),
                    group.stream().map(DivisionSummaryRow::net).reduce(BigDecimal.ZERO, BigDecimal::add)));
        } else {
            for (var row : divisions) rows.add(java.util.Arrays.asList(row.wingName(), row.divisionName(),
                    row.employeeCount(), row.gross(), row.deductions(), row.net()));
        }
        return ReportExport.render("Finalized payroll - " + scope + " summary", "wing".equals(scope)
                ? List.of("Wing", "Divisions", "Employees", "Gross", "Deductions", "Net")
                : List.of("Wing", "Division", "Employees", "Gross", "Deductions", "Net"), rows, format);
    }

    @Transactional(transactionManager = "dataSourceTransactionManager")
    public byte[] employeeExport(long employeeId, boolean revisions, String format) {
        List<List<?>> rows = new java.util.ArrayList<>();
        List<String> headers;
        if (revisions) {
            for (var row : employeeRevisions(employeeId)) rows.add(java.util.Arrays.asList(row.componentCode(), row.componentName(),
                    row.effectiveFrom(), row.oldAmount(), row.newAmount(), row.status(), row.reason()));
            headers = List.of("Code", "Component", "Effective from", "Previous amount", "New amount", "Status", "Reason");
        } else {
            for (var row : employeeHistory(employeeId).rows()) rows.add(java.util.Arrays.asList(row.period(), row.recordSource(),
                    row.componentCode(), row.amount(), "IMPORTED_HISTORY".equals(row.recordSource()) ? row.sourceStatus() : row.batchStatus(), row.gross(), row.deductions(), row.net()));
            headers = List.of("Period", "Record", "Component", "Amount", "Status", "Gross", "Deductions", "Net");
        }
        Long division = jdbcTemplate.queryForObject("SELECT division_id FROM public.employees WHERE id = ?", Long.class, employeeId);
        ReportExport.audit(jdbcTemplate, null, division, "REPORT_EXPORT", "employee-" + employeeId + (revisions ? "-revisions:" : "-history:") + format);
        return ReportExport.render("Employee " + employeeId + (revisions ? " salary revisions" : " payroll history"), headers, rows, format);
    }

    @Transactional(transactionManager = "dataSourceTransactionManager")
    public byte[] monthlyExport(String format) {
        rlsContext.setCurrentUser();
        var periods = jdbcTemplate.query("SELECT id, to_char(period_start, 'YYYY-MM') AS label FROM public.payroll_periods ORDER BY period_start DESC, id DESC LIMIT 6",
                (rs, n) -> java.util.Map.entry(rs.getLong("id"), rs.getString("label")));
        List<List<?>> rows = new java.util.ArrayList<>();
        for (var period : periods) {
            var divisions = divisionSummary(period.getKey());
            rows.add(java.util.Arrays.asList(period.getValue(), divisions.isEmpty() ? "No finalized data" : "Finalized",
                    divisions.isEmpty() ? null : divisions.stream().map(DivisionSummaryRow::gross).reduce(BigDecimal.ZERO, BigDecimal::add),
                    divisions.isEmpty() ? null : divisions.stream().map(DivisionSummaryRow::deductions).reduce(BigDecimal.ZERO, BigDecimal::add),
                    divisions.isEmpty() ? null : divisions.stream().map(DivisionSummaryRow::net).reduce(BigDecimal.ZERO, BigDecimal::add)));
            for (var division : divisions) ReportExport.audit(jdbcTemplate, division.wingId(), division.divisionId(), "REPORT_EXPORT", "monthly-summary:" + format);
        }
        return ReportExport.render("Recent six authorized periods", List.of("Period", "Availability", "Gross", "Deductions", "Net"), rows, format);
    }

    public record QualityCheck(String code, long affectedRecords) { }

    @Transactional(transactionManager = "dataSourceTransactionManager", readOnly = true)
    public List<QualityCheck> dataQuality() {
        rlsContext.setCurrentUser();
        return jdbcTemplate.query("""
                SELECT 'MISSING_EMPLOYEE_IDENTIFIER' AS code, count(*) AS affected FROM public.employees
                  WHERE btrim(employee_code) = '' OR btrim(hrms_id) = '' OR btrim(name) = ''
                UNION ALL SELECT 'MISSING_OR_INACTIVE_DIVISION', count(*) FROM public.employees e
                  LEFT JOIN public.divisions d ON d.id=e.division_id WHERE d.id IS NULL OR (e.status='ACTIVE' AND d.status<>'ACTIVE')
                UNION ALL SELECT 'FUTURE_DATE_OF_BIRTH', count(*) FROM public.employees WHERE date_of_birth > current_date
                UNION ALL SELECT 'PAYROLL_TOTAL_MISMATCH', count(*) FROM public.salary_transactions
                  WHERE gross_salary - total_deductions <> net_salary
                UNION ALL SELECT 'OVERLAPPING_SALARY_VALUES', count(*) FROM public.employee_salary_values a
                  JOIN public.employee_salary_values b ON a.id < b.id AND a.employee_id=b.employee_id
                    AND a.salary_component_id=b.salary_component_id
                    AND daterange(a.effective_from,a.effective_to,'[]') && daterange(b.effective_from,b.effective_to,'[]')
                ORDER BY code
                """, (rs, n) -> new QualityCheck(rs.getString("code"), rs.getLong("affected")));
    }

    static String toCsv(List<DivisionSummaryRow> rows) {
        StringBuilder csv = new StringBuilder(
                "wing,division,employees,gross,deductions,net\r\n"
        );

        for (DivisionSummaryRow row : rows) {
            csv.append(csvField(row.wingName())).append(',')
                    .append(csvField(row.divisionName())).append(',')
                    .append(row.employeeCount()).append(',')
                    .append(plain(row.gross())).append(',')
                    .append(plain(row.deductions())).append(',')
                    .append(plain(row.net())).append("\r\n");
        }

        return csv.toString();
    }

    private static String csvField(String value) {
        return ReportExport.csvField(value);
    }

    private static String plain(BigDecimal value) {
        return value == null ? "0" : value.toPlainString();
    }
}
