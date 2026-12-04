package SSGA_Backend.admin;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcTemplate;

class AdminEmployeeLinkTest {
    @Test void selfServiceCannotCreateAnUnlinkedOrUnknownEmployeeAccount() {
        for (String code : new String[]{null, "NO-SUCH-EMPLOYEE"}) {
            var jdbc = new FakeJdbcTemplate();
            jdbc.answer("app.current_user_id", 7L).answer("SELECT EXISTS", true);
            jdbc.row("SELECT max_scope", Map.of("max_scope", "SELF"));
            var service = new AdminUserService(jdbc, mock(RlsContext.class));
            var request = new AdminDtos.UserCreateRequest("synthetic", "Synthetic", null, code,
                    "SyntheticOnly!2029", List.of(new AdminDtos.UserScope(4L, null, null)));
            var error = assertThrows(ResponseStatusException.class, () -> service.create(request));
            assertEquals(HttpStatus.BAD_REQUEST, error.getStatusCode());
            assertFalse(jdbc.executedSqlContaining("INSERT INTO public.users"));
        }
    }
}
