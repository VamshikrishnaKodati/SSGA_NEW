package SSGA_Backend.report;

import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/reports")
public class ReportController {

    private final ReportService reportService;

    public ReportController(ReportService reportService) {
        this.reportService = reportService;
    }

    @GetMapping("/payroll-summary")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('report.view')"
    )
    public ResponseEntity<PayrollSummaryResponse> payrollSummary(
            @RequestParam(required = false) Long periodId,
            @RequestParam(required = false) String status
    ) {
        return ResponseEntity.ok(reportService.summary(periodId, status));
    }

    @GetMapping(value = "/payroll-summary.csv", produces = "text/csv")
    @PreAuthorize("hasRole('SYS_ADMIN') or (hasAuthority('report.view') and hasAuthority('export.download'))")
    public ResponseEntity<byte[]> payrollSummaryCsv(@RequestParam(required = false) Long periodId,
            @RequestParam(required = false) String status) {
        return SSGA_Backend.reports.ReportExport.response("payroll-summary", "csv", reportService.export(periodId, status, "csv"));
    }

    @GetMapping("/payroll-summary/export")
    @PreAuthorize("(hasAuthority('report.view') and hasAuthority('export.download')) or hasRole('SYS_ADMIN')")
    public ResponseEntity<byte[]> export(@RequestParam(required = false) Long periodId,
            @RequestParam(required = false) String status, @RequestParam String format) {
        return SSGA_Backend.reports.ReportExport.response("payroll-summary", format, reportService.export(periodId, status, format));
    }
}
