package SSGA_Backend.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

class ApiExceptionHandlerTest {

    private final ApiExceptionHandler handler = new ApiExceptionHandler();

    @Test
    void aConflictCarriesItsReasonSoTheCallerKnowsWhyItWasRefused() {
        var response = handler.handleResponseStatus(new ResponseStatusException(
                HttpStatus.CONFLICT,
                "Cannot generate a bank file while payable employees have no bank details: QA3001 (Test)"));

        assertEquals(HttpStatus.CONFLICT, response.getStatusCode());
        assertTrue(
                response.getBody().contains("no bank details"),
                "the reason must reach the caller, not just the server log");
    }

    @Test
    void aStatusExceptionWithNoReasonStillReturnsABody() {
        var response = handler.handleResponseStatus(
                new ResponseStatusException(HttpStatus.NOT_FOUND));

        assertEquals(HttpStatus.NOT_FOUND, response.getStatusCode());
        assertEquals("404 NOT_FOUND", response.getBody());
    }
    @Test
    void inaccessibleJdbcRecordReturnsNotFoundWithoutSqlDetails() {
        var response = handler.handleNotFound(
                new org.springframework.dao.EmptyResultDataAccessException(1));
        assertEquals(HttpStatus.NOT_FOUND, response.getStatusCode());
        assertEquals("Record not found or not accessible.", response.getBody());
    }
}