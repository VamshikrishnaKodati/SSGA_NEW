package SSGA_Backend.security;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import jakarta.servlet.FilterChain;

class ActiveSessionFilterTest {
    @AfterEach void clear() { SecurityContextHolder.clearContext(); }

    @Test void disabledAccountInvalidatesAnExistingSessionBeforeControllerAccess() throws Exception {
        var users = mock(SsgaUserDetailsService.class);
        var assignments = mock(ActiveRoleAssignmentService.class);
        var principal = new SsgaPrincipal(1, "synthetic", "", true, true, List.of(), 7L);
        SecurityContextHolder.getContext().setAuthentication(UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of()));
        when(users.loadUserByUsername("synthetic")).thenReturn(new SsgaPrincipal(1, "synthetic", "", false, true, List.of()));
        var request = new MockHttpServletRequest(); var session = request.getSession();
        var response = new MockHttpServletResponse(); var chain = mock(FilterChain.class);
        new ActiveSessionFilter(users, assignments).doFilter(request, response, chain);
        assertEquals(401, response.getStatus());
        assertNull(SecurityContextHolder.getContext().getAuthentication());
        assertTrue(((org.springframework.mock.web.MockHttpSession)session).isInvalid());
        verifyNoInteractions(chain);
    }

    @Test void revokedAssignmentDoesNotKeepItsOldPermissions() throws Exception {
        var users = mock(SsgaUserDetailsService.class); var assignments = mock(ActiveRoleAssignmentService.class);
        var principal = new SsgaPrincipal(1, "synthetic", "", true, true, List.of(), 7L);
        SecurityContextHolder.getContext().setAuthentication(UsernamePasswordAuthenticationToken.authenticated(principal, null, List.of()));
        when(users.loadUserByUsername("synthetic")).thenReturn(principal);
        when(assignments.findAssignments(1)).thenReturn(List.of());
        var response = new MockHttpServletResponse(); var chain = mock(FilterChain.class);
        new ActiveSessionFilter(users, assignments).doFilter(new MockHttpServletRequest(), response, chain);
        assertEquals(401, response.getStatus()); verifyNoInteractions(chain);
    }
}
