package SSGA_Backend.importer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;

import java.util.HashMap;
import org.junit.jupiter.api.Test;
import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcTemplate;
import tools.jackson.databind.json.JsonMapper;

class ImportJobSummaryTest {
    @Test
    void listsWorkflowContextUnderTheCurrentRlsIdentity() {
        var jdbc = new FakeJdbcTemplate() {
            @Override
            public <T> java.util.List<T> query(String sql, org.springframework.jdbc.core.RowMapper<T> mapper) {
                return super.query(sql, mapper, new Object[0]);
            }
        };
        var rls = mock(RlsContext.class);
        var row = new HashMap<String, Object>();
        row.put("id", 37L);
        row.put("status", "APPROVED");
        row.put("returned_for_correction", false);
        for (String field : new String[]{"total_rows", "valid_rows", "error_rows", "warning_rows"}) row.put(field, 0);
        row.put("uploaded_by", 1L);
        row.put("approved_by", 2L);
        row.put("uploaded_by_name", "Synthetic Maker");
        row.put("approved_by_name", "Synthetic Checker");
        row.put("last_actor_id", 2L);
        row.put("last_actor_name", "Synthetic Checker");
        row.put("scope_label", "Wing 03 / Division 17");
        row.put("period_start", "2026-11-01");
        jdbc.row("FROM public.import_jobs j", row);
        var service = new ImportJobService(jdbc, rls, mock(JsonMapper.class), ".", 1000);
        var summary = service.list().getFirst();
        verify(rls).setCurrentUser();
        assertEquals(37, summary.jobId());
        assertEquals(2L, summary.workflow().approvedBy());
        assertEquals("Synthetic Checker", summary.workflow().lastActorName());
        assertEquals("Wing 03 / Division 17", summary.workflow().scopeLabel());
        assertEquals("2026-11-01", summary.workflow().periodStart());
        row.put("returned_for_correction", true);
        assertTrue(service.list().getFirst().returnedForCorrection());
    }
}
