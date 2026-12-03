package SSGA_Backend.payroll;

public record PayrollRecalculateRequest(Boolean confirmed, Long version, String reason) {}
