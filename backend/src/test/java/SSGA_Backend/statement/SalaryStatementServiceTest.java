package SSGA_Backend.statement;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;

import java.math.BigDecimal;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

class SalaryStatementServiceTest {
    @TempDir Path storage;
    private FakeJdbcTemplate jdbc;
    private SalaryStatementService service;
    private String payloadSha;
    private Map<String, Object> statementFixture;

    @BeforeEach
    void setUp() {
        jdbc = new FakeJdbcTemplate() {
            @Override
            public <T> T queryForObject(String sql, Class<T> type, Object... args) {
                if (sql.contains("INSERT INTO public.salary_statements")) {
                    payloadSha = (String) args[9];
                }
                return super.queryForObject(sql, type, args);
            }
        };
        jdbc.answer("app.can_access_division", true);
        jdbc.answer("app.current_user_id", 7L);
        jdbc.answer("MAX(version)", 1);
        jdbc.answer("INSERT INTO public.salary_statements", 77L);
        service = new SalaryStatementService(jdbc, mock(RlsContext.class),
                JsonMapper.builder().build(), storage.toString());
        finalizedRun(11L, 101L, "SYNTHETIC-001");
    }

    private void finalizedRun(long batchId, long transactionId, String hrmsId) {
        jdbc.row("FROM public.payroll_batches b", Map.of(
                "id", batchId, "status", "FINALIZED", "period_id", 1L,
                "period_year", 2026, "period_month", 10, "division_id", 2L,
                "wing_id", 3L, "division_name", "Synthetic Division"));
        jdbc.row("FROM public.salary_transactions", Map.of(
                "id", transactionId, "employee_id", 4L, "hrms_id_snapshot", hrmsId,
                "name_snapshot", "Synthetic Employee", "gross_salary", new BigDecimal("1000.10"),
                "total_deductions", new BigDecimal("100.05"), "net_salary", new BigDecimal("900.05")));
        Map<String, Object> statement = new LinkedHashMap<>();
        for (String field : new String[]{"id", "transaction_id", "employee_id", "period_id",
                "wing_id", "division_id", "file_size_bytes", "generated_by"}) {
            statement.put(field, 1L);
        }
        statement.put("version", 1);
        statement.put("period_year", 2026);
        statement.put("period_month", 10);
        statement.put("generated_at", Timestamp.from(Instant.parse("2026-11-01T00:00:00Z")));
        statementFixture = statement;
        jdbc.row("FROM public.salary_statements s", statement);
    }

    @Test
    void separateRunsForSameEmployeeAndPeriodKeepSeparateStatements() throws Exception {
        service.generateForBatch(11L);
        Path monthly;
        try (var paths = Files.walk(storage)) {
            monthly = paths.filter(Files::isRegularFile).findFirst().orElseThrow();
        }
        byte[] original = Files.readAllBytes(monthly);
        finalizedRun(12L, 102L, "SYNTHETIC-001");
        service.generateForBatch(12L);

        try (var paths = Files.walk(storage)) {
            assertEquals(2, paths.filter(Files::isRegularFile).count(),
                    "monthly and supplementary runs must not share a file or statement number");
        }
        assertArrayEquals(original, Files.readAllBytes(monthly));
        assertTrue(jdbc.calledWith("STMT-2026-10-t101-v1"));
        assertTrue(jdbc.calledWith("STMT-2026-10-t102-v1"));
    }

    @Test
    void fileIdentityDoesNotUseUntrustedHrmsTextAndFitsSchema() throws Exception {
        finalizedRun(11L, Long.MAX_VALUE, "../../outside/employee");
        service.generateForBatch(11L);
        String statementNo = "STMT-2026-10-t" + Long.MAX_VALUE + "-v1";
        assertTrue(statementNo.length() <= 60);
        assertTrue(Files.exists(storage.resolve("2026-10/" + statementNo + ".pdf")));
        assertTrue(jdbc.calledWith(statementNo));
    }

    @Test
    void unchangedSnapshotRetryDoesNotIssueOrWriteAnotherFile() throws Exception {
        service.generateForBatch(11L);
        jdbc.row("SELECT id, payload_sha256", Map.of("id", 77L, "payload_sha256", payloadSha));
        jdbc.executed().clear();
        var retry = service.generateForBatch(11L);
        assertEquals(1, retry.skipped());
        assertEquals(0, retry.generated());
        assertFalse(jdbc.executedSqlContaining("INSERT INTO public.salary_statements"));
        try (var paths = Files.walk(storage)) {
            assertEquals(1, paths.filter(Files::isRegularFile).count());
        }
    }

    @Test
    void outOfScopeBatchCannotWriteStatements() throws Exception {
        jdbc.answer("app.can_access_division", false);
        var error = assertThrows(ResponseStatusException.class, () -> service.generateForBatch(11L));
        assertEquals(HttpStatus.FORBIDDEN, error.getStatusCode());
        assertFalse(jdbc.executedSqlContaining("INSERT INTO public.salary_statements"));
        try (var paths = Files.list(storage)) {
            assertEquals(0, paths.count());
        }
    }
    @Test
    void downloadsPreserveStoredBytesAndRejectCorruptOrEscapingFiles() throws Exception {
        byte[] pdf = StatementPdfRenderer.render(Map.of());
        Path file = storage.resolve("frozen.pdf");
        Files.write(file, pdf);
        statementFixture.put("file_key", "frozen.pdf");
        statementFixture.put("file_sha256", java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(pdf)));
        statementFixture.put("statement_no", "SYNTHETIC-FROZEN");
        statementFixture.put("payload", "{}");
        org.springframework.security.core.context.SecurityContextHolder.getContext().setAuthentication(
                new org.springframework.security.authentication.TestingAuthenticationToken("synthetic", null, "statement.download"));
        try {
        assertArrayEquals(pdf, service.download(1L).content());
        Files.writeString(file, "corrupt");
        assertThrows(IllegalStateException.class, () -> service.download(1L));
        statementFixture.put("file_key", "../outside.pdf");
        assertThrows(IllegalStateException.class, () -> service.download(1L));
        } finally { org.springframework.security.core.context.SecurityContextHolder.clearContext(); }
    }

}
