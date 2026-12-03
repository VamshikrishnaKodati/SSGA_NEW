package SSGA_Backend.payroll;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcOperations;

class PayrollRecalculationTest {
    @Test void replacementRequiresExplicitConfirmationAndReason() {
        var jdbc = new FakeJdbcOperations();
        var service = new PayrollBatchService(jdbc, mock(RlsContext.class));
        for (var request : java.util.List.of(new PayrollRecalculateRequest(false, 1L, "reason"),
                new PayrollRecalculateRequest(true, null, "reason"), new PayrollRecalculateRequest(true, 1L, " "))) {
            assertEquals(HttpStatus.BAD_REQUEST, assertThrows(ResponseStatusException.class,
                    () -> service.recalculate(9L, request)).getStatusCode());
        }
        assertFalse(jdbc.executedSqlContaining("DELETE"));
    }

    @Test void anotherPreparerCannotReplaceTheMakersCalculation() {
        var jdbc = batch("DRAFT", 2L);
        assertEquals(HttpStatus.FORBIDDEN, error(jdbc, 4L).getStatusCode());
        assertFalse(jdbc.executedSqlContaining("DELETE"));
    }

    @Test void submittedApprovedAndFinalizedCalculationsCannotBeReplaced() {
        for (String status : java.util.List.of("SUBMITTED", "APPROVED", "FINALIZED", "REJECTED", "REOPENED")) {
            var jdbc = batch(status, 1L);
            assertEquals(HttpStatus.CONFLICT, error(jdbc, 4L).getStatusCode());
            assertFalse(jdbc.executedSqlContaining("DELETE"));
        }
    }

    @Test void aStaleReviewCannotReplaceTheCurrentDraft() {
        var jdbc = batch("DRAFT", 1L);
        assertEquals(HttpStatus.CONFLICT, error(jdbc, 3L).getStatusCode());
        assertFalse(jdbc.executedSqlContaining("DELETE"));
    }

    private FakeJdbcOperations batch(String status, long maker) {
        return new FakeJdbcOperations().answer("app.current_user_id", 1L)
                .row("FROM public.payroll_batches WHERE", Map.of("period_id", 1L, "division_id", 1L,
                        "version", 4L, "status", status, "run_type", "MONTHLY", "maker_id", maker));
    }
    private ResponseStatusException error(FakeJdbcOperations jdbc, long version) {
        var service = new PayrollBatchService(jdbc, mock(RlsContext.class));
        return assertThrows(ResponseStatusException.class,
                () -> service.recalculate(9L, new PayrollRecalculateRequest(true, version, "Synthetic replacement")));
    }
}
