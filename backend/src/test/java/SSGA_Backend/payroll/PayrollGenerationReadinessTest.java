package SSGA_Backend.payroll;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.mock;
import java.math.BigDecimal;
import java.sql.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcTemplate;

class PayrollGenerationReadinessTest {
    private FakeJdbcTemplate fixture(boolean access) {
        Map<String, Object> employee = new HashMap<>();
        employee.put("id", 1L); employee.put("hrms_id", "SYN-001");
        employee.put("employee_code", "EMP-001"); employee.put("name", "Synthetic Employee");
        employee.put("division_id", 9L); employee.put("wing_id", 3L);
        employee.put("basic_pay", new BigDecimal("50000"));
        Map<String, Object> component = new HashMap<>();
        component.put("id", 2L); component.put("component_code", "INCOME_TAX");
        component.put("component_name", "Income Tax"); component.put("category", "DEDUCTION");
        component.put("calculation_type", "PERCENTAGE"); component.put("base_code", "BASIC_PAY");
        return new FakeJdbcTemplate()
                .row("FROM public.payroll_periods", Map.of("id", 4L, "organization_id", 11L,
                        "period_year", 2026, "period_month", 4,
                        "period_start", Date.valueOf("2026-04-01"), "status", "OPEN"))
                .row("FROM public.divisions d", Map.of("id", 9L, "wing_id", 3L,
                        "name", "Synthetic Division", "organization_id", 11L))
                .answer("app.can_access_division", access)
                .row("FROM public.salary_components", component)
                .row("FROM public.employees e", employee);
    }
    @Test void missingTaxIsReportedWithoutWritesAndUsesGenerationSelection() {
        var jdbc = fixture(true);
        var result = new PayrollBatchService(jdbc, mock(RlsContext.class)).generationReadiness(4, 9, "MONTHLY");
        assertFalse(result.ready());
        assertEquals(1, result.employeeCount());
        assertEquals(1, result.affectedEmployees());
        assertEquals("INCOME_TAX", result.employees().getFirst().issues().getFirst().componentCode());
        assertTrue(jdbc.executedSqlContaining("st.status = 'ON_HOLD'"));
        assertTrue(jdbc.executed().stream().allMatch(sql -> sql.stripLeading().startsWith("SELECT")));
    }
    @Test void explicitZeroTaxMakesEmployeeReady() {
        var jdbc = fixture(true).row("FROM public.employee_salary_values", Map.of(
                "employee_id", 1L, "salary_component_id", 2L, "amount", BigDecimal.ZERO, "source_details", "{}"));
        var result = new PayrollBatchService(jdbc, mock(RlsContext.class)).generationReadiness(4, 9, "MONTHLY");
        assertTrue(result.ready());
        assertEquals(0, result.affectedEmployees());
    }
    @Test void outOfScopeCannotReadEmployeeSources() {
        var jdbc = fixture(false);
        var error = assertThrows(ResponseStatusException.class, () ->
                new PayrollBatchService(jdbc, mock(RlsContext.class)).generationReadiness(4, 9, "MONTHLY"));
        assertEquals(HttpStatus.FORBIDDEN, error.getStatusCode());
        assertFalse(jdbc.executedSqlContaining("FROM public.employees"));
    }
    @Test void resolverCollectsEveryBlockerAndGenerationStillRejectsThem() {
        var components = List.of(
                new PayrollBatchService.Component(1, "INCOME_TAX", "Tax", "DEDUCTION", "PERCENTAGE", null, "BASIC_PAY"),
                new PayrollBatchService.Component(2, "CCA", "CCA", "EARNING", "SLAB", null, null));
        var result = PayrollBatchService.resolveCalculation(components, new BigDecimal("50000"), Map.of(), "SYN-001");
        assertEquals(List.of("INCOME_TAX", "CCA"), result.issues().stream().map(
                PayrollGenerationReadinessResponse.ComponentIssue::componentCode).toList());
        assertThrows(ResponseStatusException.class, () -> PayrollBatchService.resolveAmounts(
                components, new BigDecimal("50000"), Map.of(), "SYN-001"));
        assertTrue(PayrollBatchService.resolveCalculation(components, null,
                Map.of(1L, BigDecimal.ZERO, 2L, new BigDecimal("50")), "SYN-001").issues().isEmpty());
    }
}
