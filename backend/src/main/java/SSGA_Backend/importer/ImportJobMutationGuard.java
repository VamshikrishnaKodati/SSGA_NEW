package SSGA_Backend.importer;

import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.server.ResponseStatusException;

final class ImportJobMutationGuard {
    private ImportJobMutationGuard() {}
    static void lockEditable(JdbcTemplate jdbc, long jobId) {
        var rows = jdbc.queryForList("SELECT status FROM public.import_jobs WHERE id = ? FOR UPDATE", jobId);
        if (rows.isEmpty()) throw new ResponseStatusException(HttpStatus.NOT_FOUND, "Import job not found.");
        requireEditable(rows.get(0).get("status").toString());
    }
    static void requireEditable(String status) {
        if (!Set.of("UPLOADED", "VALIDATING", "VALIDATED", "HAS_ERRORS", "REOPENED").contains(status)) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Submitted import data is frozen. Reopen the job, edit and validate, then obtain fresh approval.");
        }
    }
}
