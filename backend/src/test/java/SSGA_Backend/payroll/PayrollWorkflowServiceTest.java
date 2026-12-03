package SSGA_Backend.payroll;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcOperations;

class PayrollWorkflowServiceTest {

    private static final long MAKER_ID = 7L;
    private static final long ACTOR_ID = 42L;

    private FakeJdbcOperations jdbc;
    private PayrollWorkflowService service;

    @BeforeEach
    void setUp() {
        jdbc = new FakeJdbcOperations();
        jdbc.answer("app.current_user_id", ACTOR_ID);
        jdbc.answer("app.write_audit_log", 1L);
        jdbc.answer("status = 'VERIFIED'", 1);
        jdbc.answer("SELECT count(*) FROM public.salary_transactions", 1);
        jdbc.row("FROM public.payroll_batches", batchRow("SUBMITTED"));

        service = new PayrollWorkflowService(jdbc, mock(RlsContext.class));
    }

    private Map<String, Object> batchRow(String status) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", 11L);
        row.put("version", 1L);
        row.put("maker_id", MAKER_ID);
        row.put("status", status);
        row.put("net_total", new BigDecimal("1000"));
        row.put("period_id", 1L);
        row.put("division_id", 1L);
        row.put("organization_id", 2L);
        row.put("run_type", "MONTHLY");
        row.put("draft_imported", false);
        return row;
    }

    @Test
    void readinessIdentifiesTheEmployeeForEachBlockingIssue() {
        jdbc.row("FROM public.payroll_batches", batchRow("DRAFT"));
        Map<String, Object> transaction = new LinkedHashMap<>();
        transaction.put("id", 91L);
        transaction.put("hrms_id_snapshot", "SYN-001");
        transaction.put("name_snapshot", "Synthetic Employee");
        transaction.put("status", "DRAFT");
        transaction.put("line_count", 0);
        jdbc.row("FROM public.salary_transactions st", transaction);

        PayrollReadinessResponse response = service.readiness(11L);

        assertEquals(false, response.readyToVerify());
        assertEquals(1, response.rowIssues().size());
        assertEquals(91L, response.rowIssues().getFirst().transactionId());
        assertEquals("SYN-001", response.rowIssues().getFirst().hrmsId());
        assertEquals(response.issues(), response.rowIssues().getFirst().issues());
    }

    @Test
    void approveUsesTheAuthoritativeReviewRoutine() {
        jdbc.answer("app.review_payroll_batch", 5L);

        PayrollBatchStatusResponse response = service.approve(11L);

        assertEquals("APPROVED", response.status());
        assertTrue(jdbc.executedSqlContaining("app.review_payroll_batch"),
                "approval must go through app.review_payroll_batch so the "
                        + "approval history and the scoped audit entry are "
                        + "written");
    }

    @Test
    void underReviewBatchCanUseTheAuthoritativeReviewRoutine() {
        jdbc.row("FROM public.payroll_batches", batchRow("UNDER_REVIEW"));
        jdbc.answer("app.review_payroll_batch", 5L);

        PayrollBatchStatusResponse response = service.approve(11L);

        assertEquals("APPROVED", response.status());
    }

    @Test
    void approvalRequiresAnApprovingAuthority() {
        jdbc.failOn("app.review_payroll_batch",
                new DataAccessResourceFailureException("approval permission denied"));
        ResponseStatusException error = assertThrows(
                ResponseStatusException.class, () -> service.approve(11L));
        assertEquals(HttpStatus.FORBIDDEN, error.getStatusCode());
    }

    @Test
    void rejectionWithoutReasonIsRefused() {
        jdbc.answer("status = 'REJECTED'", 1);
        assertThrows(ResponseStatusException.class,
                () -> service.reject(11L, null));
    }
}