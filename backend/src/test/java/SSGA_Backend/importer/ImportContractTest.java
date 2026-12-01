package SSGA_Backend.importer;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

class ImportContractTest {
    @Test void wideAndLongHaveDifferentRequirements() {
        var options = Map.of("layout", "WIDE", "effectiveFromDefault", "2026-10-01");
        var wide = Map.of("hrmsId", "HRMS", "componentColumns", Map.of("BASIC", "Basic"));
        assertDoesNotThrow(() -> ImportContract.validate("SALARY_ENTITLEMENTS", wide, options));
        assertThrows(ResponseStatusException.class, () -> ImportContract.validate("SALARY_ENTITLEMENTS", wide, Map.of("layout", "LONG")));
        assertDoesNotThrow(() -> ImportContract.validate("SALARY_ENTITLEMENTS", Map.of("employeeCode","Code","componentCode","Component","amount","Amount","effectiveFrom","From"), Map.of("layout","LONG")));
        assertThrows(ResponseStatusException.class, () -> ImportContract.validate("SALARY_ENTITLEMENTS", Map.of("employeeCode","Code"), options));
    }
    @Test void registrationAllowsServerIdentityAndScopedDivisionDefault() {
        assertDoesNotThrow(() -> ImportContract.validate("EMPLOYEE_MASTER", Map.of("employeeName", "Name"), Map.of("divisionDefault", "IT-D1")));
        assertThrows(ResponseStatusException.class, () -> ImportContract.validate("EMPLOYEE_MASTER", Map.of("employeeName", "Name"), Map.of()));
        assertThrows(ResponseStatusException.class, () -> ImportContract.validate("EMPLOYEE_MASTER_AND_COMPONENTS", Map.of("employeeName","Name","componentCode","Component","amount","Amount"), Map.of("layout","LONG","divisionDefault","IT-D1","effectiveFromDefault","2026-10-01")));
    }
    @Test void historyAndMonthlyPayrollRemainDifferentOperations() {
        assertThrows(ResponseStatusException.class, () -> ImportContract.validate("MONTHLY_PAYROLL", Map.of(), Map.of()));
        assertDoesNotThrow(() -> ImportContract.validate("PAYROLL_HISTORY", Map.of("hrmsId","HRMS","componentCode","Component","amount","Amount","payrollMonth","Month"), Map.of("periodYearDefault",2026)));
    }
    @Test void staleVersionAndPostSubmissionEditsFailClosed() {
        int version = ImportContract.version();
        assertTrue(version > 0);
        assertThrows(ResponseStatusException.class, () -> ImportContract.requireVersion(version - 1));
        for (String status : List.of("AWAITING_APPROVAL","APPROVED","IMPORTING","IMPORTED","DRAFT_IMPORTED")) assertThrows(ResponseStatusException.class, () -> ImportJobMutationGuard.requireEditable(status));
        assertDoesNotThrow(() -> ImportJobMutationGuard.requireEditable("REOPENED"));
    }
}
