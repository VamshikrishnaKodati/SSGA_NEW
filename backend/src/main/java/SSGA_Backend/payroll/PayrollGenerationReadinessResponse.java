package SSGA_Backend.payroll;

import java.util.List;

public record PayrollGenerationReadinessResponse(
        long periodId, long divisionId, String runType, boolean ready,
        int employeeCount, long affectedEmployees, List<String> issues,
        List<Employee> employees
) {
    public record ComponentIssue(String componentCode, String message) {}
    public record Employee(long employeeId, String employeeCode, String hrmsId,
            String name, List<ComponentIssue> issues) {}
}
