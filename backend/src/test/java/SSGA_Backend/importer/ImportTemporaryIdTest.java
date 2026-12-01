package SSGA_Backend.importer;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.server.ResponseStatusException;
import SSGA_Backend.security.RlsContext;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ImportTemporaryIdTest {
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);
    private final ImportJobWorkflowService service = new ImportJobWorkflowService(
            jdbc, mock(RlsContext.class), JsonMapper.builder().build(), mock(ImportJobProgressService.class), "");

    @Test void allocatorReturnsTheCompleteTextIdentifier() {
        when(jdbc.queryForObject("SELECT app.allocate_import_temp_hrms()", String.class)).thenReturn("T-0042");
        assertEquals("T-0042", ReflectionTestUtils.invokeMethod(service, "nextTemporaryId"));
    }

    @Test void invalidAllocatorResultsFailClosed() {
        for (String id : new String[] {null, "42", "T-0000", "T-10000"}) {
            when(jdbc.queryForObject("SELECT app.allocate_import_temp_hrms()", String.class)).thenReturn(id);
            assertThrows(ResponseStatusException.class, () -> ReflectionTestUtils.invokeMethod(service, "nextTemporaryId"));
        }
    }
}
