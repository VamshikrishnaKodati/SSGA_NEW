package SSGA_Backend.security;

import java.io.IOException;
import java.util.List;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.web.filter.OncePerRequestFilter;

/** Recheck mutable account/assignment state instead of trusting a stale login session. */
public final class ActiveSessionFilter extends OncePerRequestFilter {
    private final SsgaUserDetailsService users;
    private final ActiveRoleAssignmentService assignments;

    public ActiveSessionFilter(SsgaUserDetailsService users, ActiveRoleAssignmentService assignments) {
        this.users = users; this.assignments = assignments;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof SsgaPrincipal principal) {
            try {
                var current = (SsgaPrincipal) users.loadUserByUsername(principal.getUsername());
                Long scope = principal.getActiveRoleScopeId();
                if (!current.isEnabled() || !current.isAccountNonLocked() || current.getUserId() != principal.getUserId()
                        || (scope != null && assignments.findAssignments(current.getUserId()).stream()
                            .noneMatch(a -> a.assignmentId() == scope.longValue()))) {
                    reject(request, response); return;
                }
                List<SimpleGrantedAuthority> authorities = scope == null ? List.of()
                        : assignments.findAuthorities(current.getUserId(), scope).stream().map(SimpleGrantedAuthority::new).toList();
                var refreshed = new SsgaPrincipal(current.getUserId(), current.getUsername(), "", true, true, authorities, scope);
                var context = SecurityContextHolder.createEmptyContext();
                context.setAuthentication(UsernamePasswordAuthenticationToken.authenticated(refreshed, null, authorities));
                SecurityContextHolder.setContext(context);
            } catch (UsernameNotFoundException e) { reject(request, response); return; }
        }
        chain.doFilter(request, response);
    }

    private static void reject(HttpServletRequest request, HttpServletResponse response) {
        SecurityContextHolder.clearContext();
        if (request.getSession(false) != null) request.getSession(false).invalidate();
        response.setStatus(401);
    }
}
