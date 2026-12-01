package SSGA_Backend.importer;

import java.math.BigDecimal;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import SSGA_Backend.security.RlsContext;
import SSGA_Backend.security.SsgaPrincipal;
import SSGA_Backend.support.FakeJdbcOperations;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.mock;

class ImportJobReviewServiceTest {

    private ImportJobReviewService service(long userId, Map<String, Object> jobRow) {
        FakeJdbcOperations jdbc = new FakeJdbcOperations();
        jdbc.row("FROM public.import_jobs j", jobRow);
        // divisionId() queries user_role_scopes; an ORG-scoped user has none.
        SsgaPrincipal principal = new SsgaPrincipal(
                99L, "test", "test", true, true, List.of(), null);
        org.springframework.security.core.context.SecurityContextHolder
                .getContext().setAuthentication(
                        org.springframework.security.authentication
                                .UsernamePasswordAuthenticationToken
                                .authenticated(principal, null,
                                        java.util.List.of()));
        return new ImportJobReviewService(jdbc, mock(RlsContext.class));
    }

    @Test
    void summaryDoesNotFilterByUploaderSoCollaboratorsCanReadSharedJobs() {
        // The old query added `AND j.uploaded_by = ?`, which made queryForMap
        // throw EmptyResultDataAccessException for every collaborator. RLS on
        // import_jobs already restricts to the uploader, an assignee or an
        // approver, so the Java filter was both redundant and harmful.
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", 28L);
        row.put("status", "VALIDATED");
        row.put("valid_rows", 2);
        row.put("error_rows", 0);
        row.put("warning_rows", 0);
        row.put("period_start", "2026-10-01");
        row.put("period_end", "2026-10-31");
        row.put("earnings", new BigDecimal("110000"));
        row.put("deductions", new BigDecimal("0"));
        row.put("basic_pay", new BigDecimal("50000"));
        row.put("temp_id_rows", 0);
        row.put("import_type", "EMPLOYEE_MASTER_AND_COMPONENTS");

        ImportJobReviewSummaryResponse summary =
                service(99L, row).summary(28L);

        assertEquals(28L, summary.jobId());
        assertEquals("VALIDATED", summary.status());
        assertEquals(new BigDecimal("110000"),
                summary.current().earnings());
        // No error or temp-id warnings; the only remaining one is the INFO
        // about having no previous payroll to compare against, which is
        // expected for an ORG-scoped caller with no division.
        assertEquals(1, summary.warnings().size());
        assertEquals("NO_PREVIOUS_PAYROLL", summary.warnings().get(0).code());
        assertEquals("INFO", summary.warnings().get(0).severity());
    }
}