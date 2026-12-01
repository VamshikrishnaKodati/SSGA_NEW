package SSGA_Backend.importer;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;
import SSGA_Backend.security.SsgaPrincipal;
import tools.jackson.databind.json.JsonMapper;

class ImportJobAutoMapServiceTest {
    private JdbcTemplate jdbc;
    private ImportJobAutoMapService service;

    @BeforeEach
    void setUp() {
        jdbc = mock(JdbcTemplate.class);
        var principal = new SsgaPrincipal(7L, "synthetic", "test-only", true, true, List.of(), 1L);
        SecurityContextHolder.getContext().setAuthentication(
                UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of()));
        when(jdbc.queryForList(anyString(), any(Object[].class))).thenReturn(List.of(Map.of(
                "sheet_name", "Synthetic sheet", "suggested_type", "UNKNOWN",
                "headers_json", "[\"HRMS ID\",\"Component Code\",\"Amount\",\"Effective From\"]")));
        service = new ImportJobAutoMapService(jdbc, mock(RlsContext.class), JsonMapper.builder().build(), "");
    }

    @AfterEach
    void clearContext() {
        SecurityContextHolder.clearContext();
    }

    @Test
    void unsavedTypeMapsAnUnclassifiedSheetWithoutPersistingIt() throws Exception {
        var result = service.autoMap(1L, 0, " salary_entitlements ");
        assertEquals("SALARY_ENTITLEMENTS", result.importType());
        assertTrue(result.fields().stream().anyMatch(field ->
                "hrmsId".equals(field.field()) && "HRMS ID".equals(field.sourceHeader())));
        verify(jdbc, never()).update(anyString(), any(Object[].class));
    }

    @Test
    void omittedTypeKeepsTheExistingUnknownSheetResponse() throws Exception {
        var result = service.autoMap(1L, 0, null);
        assertNull(result.importType());
        assertTrue(result.fields().isEmpty());
    }

    @Test
    void unsupportedHintIsRejected() {
        var error = assertThrows(ResponseStatusException.class, () -> service.autoMap(1L, 0, "UNKNOWN"));
        assertEquals(HttpStatus.BAD_REQUEST, error.getStatusCode());
    }

    @Test
    void selectedTypeDoesNotGrantAccessToAnotherUpload() {
        when(jdbc.queryForList(anyString(), any(Object[].class))).thenReturn(List.of());
        var error = assertThrows(ResponseStatusException.class, () -> service.autoMap(1L, 0, "SALARY_ENTITLEMENTS"));
        assertEquals(HttpStatus.NOT_FOUND, error.getStatusCode());
    }
}
