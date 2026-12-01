package SSGA_Backend.payroll;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;

/**
 * Bank advice files for a finalized payroll batch.
 *
 * <p>An advice is generated once per bank group, reconciled to the batch net
 * total, and stamped with a SHA-256 checksum. A partial unique index refuses a
 * second live export for the same batch and group, so a bank cannot be paid
 * twice from one run by re-clicking export.
 *
 * <p>shortcut: the file is CSV with a header row. The bank's fixed-width layout
 * (SBI bulk credit, NEFT/RTGS) has to be supplied by the bank before this is
 * used for a real upload; the reconciliation, checksum and duplicate guard are
 * independent of the layout.
 */
@Service
public class BankAdviceService {

    static final String SBI_INTRA = "SBI_INTRA";
    static final String INTERBANK = "INTERBANK";

    private static final List<String> BANK_GROUPS =
            List.of(SBI_INTRA, INTERBANK);

    private static final String FILE_HEADER =
            "employee_code,hrms_id,account_number,ifsc_code,account_holder,net_amount";

    private final JdbcTemplate jdbcTemplate;
    private final RlsContext rlsContext;
    private final PayrollBatchService batchService;

    public BankAdviceService(
            JdbcTemplate jdbcTemplate,
            RlsContext rlsContext,
            PayrollBatchService batchService
    ) {
        this.jdbcTemplate = jdbcTemplate;
        this.rlsContext = rlsContext;
        this.batchService = batchService;
    }

    /**
     * What would be exported, per bank group, plus every payable row that would
     * be left out and why. Callers render this before generating a file.
     */
    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public BankAdvicePreviewResponse preview(long batchId) {
        rlsContext.setCurrentUser();

        PayrollBatchDetailResponse batch = batchService.getBatch(batchId);
        List<PayableRow> rows = payableRows(batchId);

        List<BankAdviceGroupPreview> groups = new ArrayList<>();

        for (String group : BANK_GROUPS) {
            groups.add(new BankAdviceGroupPreview(
                    group,
                    countInGroup(rows, group),
                    sumInGroup(rows, group)
            ));
        }

        List<BankAdviceExcluded> excluded = rows.stream()
                .filter(row -> !row.bankGroup().equals(SBI_INTRA)
                        && !row.bankGroup().equals(INTERBANK))
                .map(row -> new BankAdviceExcluded(
                        row.hrmsId(),
                        row.name(),
                        row.exclusionReason()
                ))
                .toList();

        // A file per bank group only pays everyone if every group is exported.
        // Sending the first file alone would silently leave the other bank's
        // employees unpaid, so the caller has to be able to see that.
        List<LiveRun> live = liveRuns(batchId);

        BigDecimal exportedTotal = live.stream()
                .map(LiveRun::totalAmount)
                .reduce(BigDecimal.ZERO, BigDecimal::add);

        Set<String> exportedGroups = live.stream()
                .map(LiveRun::bankGroup)
                .collect(java.util.stream.Collectors.toSet());

        boolean complete = excluded.isEmpty()
                && exportedTotal.compareTo(batch.netTotal()) == 0
                && BANK_GROUPS.stream()
                        .filter(group -> sumInGroup(rows, group).signum() > 0)
                        .allMatch(exportedGroups::contains);

        return new BankAdvicePreviewResponse(
                batch.batchId(),
                batch.status(),
                "FINALIZED".equals(batch.status()),
                batch.netTotal(),
                sumInGroup(rows, SBI_INTRA).add(sumInGroup(rows, INTERBANK)),
                complete,
                groups,
                excluded
        );
    }

    /**
     * Writes one advice file for a finalized batch.
     *
     * <p>Refuses when the batch is not finalized, when a live export already
     * exists for the group, and when any payable row is missing bank details —
     * the file must reconcile to the batch net total to the rupee.
     */
    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            rollbackFor = Exception.class
    )
    public BankAdviceRunResponse generate(long batchId, String bankGroup, boolean regenerate) {
        rlsContext.setCurrentUser();

        String group = normalizeGroup(bankGroup);
        PayrollBatchDetailResponse batch = batchService.getBatch(batchId);

        if (!"FINALIZED".equals(batch.status())) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Bank advice can only be generated from a FINALIZED batch. "
                            + "This batch is " + batch.status() + "."
            );
        }

        List<PayableRow> rows = payableRows(batchId);

        List<String> missing = rows.stream()
                .filter(row -> row.bankGroup().equals("MISSING"))
                .map(row -> row.hrmsId() + " (" + row.name() + ")")
                .toList();

        if (!missing.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "Cannot generate a bank file while payable employees have no "
                            + "bank details: " + String.join(", ", missing)
            );
        }

        List<PayableRow> inGroup = rows.stream()
                .filter(row -> row.bankGroup().equals(group))
                .toList();

        BigDecimal proposed = sum(inGroup);

        if (inGroup.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "No payable employees fall in the " + group + " group for this "
                            + "batch, so there is nothing to send the bank."
            );
        }

        // Each file covers only its own bank group, so comparing the group
        // total to the whole batch net total would make every group after the
        // first impossible to export. What must hold is that the files paid
        // together never exceed the batch.
        BigDecimal alreadyCovered = liveRuns(batchId).stream()
                .filter(run -> !run.bankGroup().equals(group))
                .map(LiveRun::totalAmount)
                .reduce(BigDecimal.ZERO, BigDecimal::add);

        if (proposed.add(alreadyCovered).compareTo(batch.netTotal()) > 0) {
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "The " + group + " file total " + proposed + " plus the "
                            + alreadyCovered + " already exported would exceed the "
                            + "batch net total " + batch.netTotal() + "."
            );
        }

        if (regenerate) {
            supersede(batchId, group);
        }

        String content = buildFile(group, inGroup);
        String checksum = sha256(content);
        String fileName = "bank-advice-" + batchId + "-" + group.toLowerCase()
                + ".csv";

        long runId;

        try {
            runId = jdbcTemplate.queryForObject(
                    """
                    INSERT INTO public.bank_advice_runs (
                        payroll_batch_id, bank_group, file_name, content,
                        row_count, total_amount, checksum, generated_by
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    RETURNING id
                    """,
                    Long.class,
                    batchId,
                    group,
                    fileName,
                    content,
                    inGroup.size(),
                    proposed,
                    checksum,
                    currentUserId()
            );
        } catch (DataIntegrityViolationException ex) {
            // A live export already exists for this batch and group.
            throw new ResponseStatusException(
                    HttpStatus.CONFLICT,
                    "A " + group + " advice already exists for this batch. "
                            + "Regenerate it to supersede the existing file."
            );
        }

        audit(batchId, "BANK_ADVICE_GENERATE", group,
                inGroup.size() + " rows, total " + proposed + ", sha256 " + checksum);

        return new BankAdviceRunResponse(
                runId,
                group,
                fileName,
                inGroup.size(),
                proposed,
                checksum,
                null
        );
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public List<BankAdviceRunResponse> list(long batchId) {
        rlsContext.setCurrentUser();

        // bank_advice_runs has no row level security of its own, so the batch is
        // the authorization boundary. Without this an operator in one division
        // could enumerate another division's advice files.
        batchService.getBatch(batchId);

        return jdbcTemplate.query(
                """
                SELECT id, bank_group, file_name, row_count, total_amount,
                       checksum, generated_at, superseded_at
                FROM public.bank_advice_runs
                WHERE payroll_batch_id = ?
                  AND superseded_at IS NULL
                ORDER BY generated_at DESC
                """,
                (rs, rowNum) -> new BankAdviceRunResponse(
                        rs.getLong("id"),
                        rs.getString("bank_group"),
                        rs.getString("file_name"),
                        rs.getInt("row_count"),
                        rs.getBigDecimal("total_amount"),
                        rs.getString("checksum"),
                        rs.getObject("generated_at", OffsetDateTime.class)
                ),
                batchId
        );
    }

    @Transactional(
            transactionManager = "dataSourceTransactionManager",
            readOnly = true
    )
    public BankAdviceFileResponse file(long runId) {
        rlsContext.setCurrentUser();

        List<BankAdviceFileResponse> files = jdbcTemplate.query(
                """
                SELECT file_name, content, checksum, payroll_batch_id
                FROM public.bank_advice_runs
                WHERE id = ? AND superseded_at IS NULL
                """,
                (rs, rowNum) -> new BankAdviceFileResponse(
                        rs.getString("file_name"),
                        rs.getString("content"),
                        rs.getString("checksum"),
                        rs.getLong("payroll_batch_id")
                ),
                runId
        );

        if (files.isEmpty()) {
            throw new ResponseStatusException(
                    HttpStatus.NOT_FOUND,
                    "Bank advice run " + runId
                            + " was not found or has been superseded by a newer file."
            );
        }

        BankAdviceFileResponse found = files.get(0);

        // Same boundary as list(): the file belongs to a batch, and a file holds
        // account numbers and salaries, so only that batch's division may read it.
        batchService.getBatch(found.payrollBatchId());

        return new BankAdviceFileResponse(
                found.fileName(),
                found.content(),
                found.checksum(),
                found.payrollBatchId()
        );
    }

    private void supersede(long batchId, String group) {
        int updated = jdbcTemplate.update(
                """
                UPDATE public.bank_advice_runs
                SET status = 'SUPERSEDED',
                    superseded_at = now(),
                    superseded_by = ?
                WHERE payroll_batch_id = ? AND bank_group = ?
                  AND superseded_at IS NULL
                """,
                currentUserId(),
                batchId,
                group
        );

        if (updated > 0) {
            audit(batchId, "BANK_ADVICE_SUPERSEDE", group,
                    updated + " previous file(s) superseded");
        }
    }

    private List<PayableRow> payableRows(long batchId) {
        return jdbcTemplate.query(
                """
                SELECT st.hrms_id_snapshot, st.name_snapshot, st.net_salary,
                       e.employee_code, e.bank_account_no, e.ifsc_code, e.bank_name
                FROM public.salary_transactions st
                JOIN public.payroll_batches b ON b.id = st.payroll_batch_id
                LEFT JOIN public.employees e ON e.id = st.employee_id
                WHERE st.payroll_batch_id = ?
                  AND st.status NOT IN ('ON_HOLD', 'TRANSFERRED')
                  AND st.net_salary <> 0
                ORDER BY st.hrms_id_snapshot
                """,
                (rs, rowNum) -> {
                    String account = rs.getString("bank_account_no");
                    String ifsc = rs.getString("ifsc_code");
                    String bankName = rs.getString("bank_name");

                    return new PayableRow(
                            rs.getString("hrms_id_snapshot"),
                            rs.getString("name_snapshot"),
                            rs.getString("employee_code"),
                            account,
                            ifsc,
                            rs.getBigDecimal("net_salary"),
                            groupFor(account, ifsc, bankName),
                            exclusionReason(account, ifsc)
                    );
                },
                batchId
        );
    }

    static String groupFor(String account, String ifsc, String bankName) {
        if (account == null || account.isBlank()
                || ifsc == null || ifsc.isBlank()) {
            return "MISSING";
        }

        String normalizedIfsc = ifsc.trim().toUpperCase(java.util.Locale.ROOT);

        if (normalizedIfsc.startsWith("SBIN")
                || (bankName != null
                        && bankName.toLowerCase(java.util.Locale.ROOT)
                                .contains("state bank"))) {
            return SBI_INTRA;
        }

        return INTERBANK;
    }

    private static String exclusionReason(String account, String ifsc) {
        boolean noAccount = account == null || account.isBlank();
        boolean noIfsc = ifsc == null || ifsc.isBlank();

        if (noAccount && noIfsc) {
            return "no bank account or IFSC";
        }

        return noAccount ? "no bank account" : "no IFSC code";
    }

    private static String buildFile(String group, List<PayableRow> rows) {
        StringBuilder file = new StringBuilder(FILE_HEADER).append('\n');

        for (PayableRow row : rows) {
            file.append(csv(row.employeeCode()))
                    .append(',').append(csv(row.hrmsId()))
                    .append(',').append(csv(row.accountNumber()))
                    .append(',').append(csv(row.ifsc()))
                    .append(',').append(csv(row.name()))
                    .append(',').append(row.netAmount().toPlainString())
                    .append('\n');
        }

        return file.toString();
    }

    /** Quotes a value only when it contains a separator, quote or newline. */
    private static String csv(String value) {
        if (value == null) {
            return "";
        }

        if (value.indexOf(',') < 0 && value.indexOf('"') < 0
                && value.indexOf('\n') < 0 && value.indexOf('\r') < 0) {
            return value;
        }

        return '"' + value.replace("\"", "\"\"") + '"';
    }

    private static int countInGroup(List<PayableRow> rows, String group) {
        return (int) rows.stream().filter(row -> row.bankGroup().equals(group)).count();
    }

    private static BigDecimal sumInGroup(List<PayableRow> rows, String group) {
        return sum(rows.stream()
                .filter(row -> row.bankGroup().equals(group))
                .toList());
    }

    private static BigDecimal sum(List<PayableRow> rows) {
        return rows.stream()
                .map(PayableRow::netAmount)
                .reduce(BigDecimal.ZERO, BigDecimal::add);
    }

    /** The live (not superseded) advice files of a batch, one row per bank group. */
    private List<LiveRun> liveRuns(long batchId) {
        return jdbcTemplate.query(
                """
                SELECT bank_group, total_amount
                FROM public.bank_advice_runs
                WHERE payroll_batch_id = ? AND superseded_at IS NULL
                """,
                (rs, rowNum) -> new LiveRun(
                        rs.getString("bank_group"),
                        rs.getBigDecimal("total_amount")
                ),
                batchId
        );
    }

    private record LiveRun(String bankGroup, BigDecimal totalAmount) {
    }

    private static String normalizeGroup(String value) {
        String normalized = value == null
                ? ""
                : value.trim().toUpperCase(java.util.Locale.ROOT);

        if (!BANK_GROUPS.contains(normalized)) {
            throw new ResponseStatusException(
                    HttpStatus.BAD_REQUEST,
                    "bankGroup must be one of " + String.join(", ", BANK_GROUPS) + "."
            );
        }

        return normalized;
    }

    private static String sha256(String content) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(
                    digest.digest(content.getBytes(StandardCharsets.UTF_8))
            );
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 is not available", ex);
        }
    }

    private long currentUserId() {
        Long userId = jdbcTemplate.queryForObject(
                "SELECT app.current_user_id()",
                Long.class
        );

        if (userId == null) {
            throw new ResponseStatusException(
                    HttpStatus.UNAUTHORIZED,
                    "An authenticated user is required."
            );
        }

        return userId;
    }

    private void audit(long batchId, String action, String group, String detail) {
        jdbcTemplate.queryForObject(
                """
                SELECT app.write_audit_log(
                    ?, 'PAYROLL_BATCH', ?::varchar,
                    NULL::bigint, NULL::bigint,
                    jsonb_build_object('bank_group', ?::text),
                    jsonb_build_object('detail', ?::text),
                    ?, NULL::uuid
                )
                """,
                Long.class,
                action,
                String.valueOf(batchId),
                group,
                detail,
                group + ": " + detail
        );
    }

    private record PayableRow(
            String hrmsId,
            String name,
            String employeeCode,
            String accountNumber,
            String ifsc,
            BigDecimal netAmount,
            String bankGroup,
            String exclusionReason
    ) {
    }

    public record BankAdviceGroupPreview(
            String bankGroup,
            int rowCount,
            BigDecimal totalAmount
    ) {
    }

    public record BankAdviceExcluded(
            String hrmsId,
            String name,
            String reason
    ) {
    }

    public record BankAdvicePreviewResponse(
            long batchId,
            String batchStatus,
            boolean finalized,
            BigDecimal netTotal,
            BigDecimal proposedTotal,
            boolean complete,
            List<BankAdviceGroupPreview> groups,
            List<BankAdviceExcluded> excluded
    ) {
    }

    public record BankAdviceRunResponse(
            long id,
            String bankGroup,
            String fileName,
            int rowCount,
            BigDecimal totalAmount,
            String checksum,
            OffsetDateTime generatedAt
    ) {
    }

    public record BankAdviceFileResponse(
            String fileName,
            String content,
            String checksum,
            long payrollBatchId
    ) {
    }
}