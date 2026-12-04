package SSGA_Backend.reports;

import java.util.List;

import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/reports")
public class PayrollReportController {

    private final PayrollReportService reportService;

    public PayrollReportController(PayrollReportService reportService) {
        this.reportService = reportService;
    }

    @GetMapping("/division-summary")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('report.view')"
    )
    public ResponseEntity<List<DivisionSummaryRow>> divisionSummary(
            @RequestParam(required = false) Long periodId
    ) {
        return ResponseEntity.ok(reportService.divisionSummary(periodId));
    }

    @GetMapping(value = "/division-summary.csv", produces = "text/csv")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or (hasAuthority('report.view') and hasAuthority('export.download'))"
    )
    public ResponseEntity<byte[]> divisionSummaryCsv(
            @RequestParam(required = false) Long periodId
    ) {
        return ReportExport.response("division-summary", "csv", reportService.summaryExport(periodId, "division", "csv"));
    }

    @GetMapping("/employees/{employeeId}/history")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('report.view')"
    )
    public ResponseEntity<EmployeeSalaryHistoryResponse> employeeHistory(
            @PathVariable long employeeId
    ) {
        return ResponseEntity.ok(reportService.employeeHistory(employeeId));
    }
    @GetMapping("/employees/{employeeId}/revisions")
    @PreAuthorize("hasAuthority('report.view') or hasRole('SYS_ADMIN')")
    public List<PayrollReportService.RevisionRow> employeeRevisions(@PathVariable long employeeId) {
        return reportService.employeeRevisions(employeeId);
    }

    @GetMapping("/{scope}-summary/export")
    @PreAuthorize("(hasAuthority('report.view') and hasAuthority('export.download')) or hasRole('SYS_ADMIN')")
    public ResponseEntity<byte[]> summaryExport(@PathVariable String scope,
            @RequestParam(required = false) Long periodId, @RequestParam String format) {
        if (!List.of("division", "wing").contains(scope)) throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.BAD_REQUEST, "Choose division or wing.");
        return ReportExport.response(scope + "-summary", format, reportService.summaryExport(periodId, scope, format));
    }

    @GetMapping("/data-quality")
    @PreAuthorize("hasAuthority('employee.view') and hasAuthority('payroll.view') and hasAuthority('report.view')")
    public List<PayrollReportService.QualityCheck> dataQuality() { return reportService.dataQuality(); }

    @GetMapping("/employees/{employeeId}/{kind}/export")
    @PreAuthorize("(hasAuthority('report.view') and hasAuthority('export.download')) or hasRole('SYS_ADMIN')")
    public ResponseEntity<byte[]> employeeExport(@PathVariable long employeeId, @PathVariable String kind, @RequestParam String format) {
        if (!List.of("history", "revisions").contains(kind)) throw new org.springframework.web.server.ResponseStatusException(
                org.springframework.http.HttpStatus.BAD_REQUEST, "Choose history or revisions.");
        return ReportExport.response("employee-" + employeeId + "-" + kind, format,
                reportService.employeeExport(employeeId, kind.equals("revisions"), format));
    }

    @GetMapping("/monthly-summary/export")
    @PreAuthorize("(hasAuthority('report.view') and hasAuthority('export.download')) or hasRole('SYS_ADMIN')")
    public ResponseEntity<byte[]> monthlyExport(@RequestParam String format) {
        return ReportExport.response("monthly-summary", format, reportService.monthlyExport(format));
    }

}
