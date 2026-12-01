package SSGA_Backend.payroll;

import java.util.List;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/payroll/batches")
public class BankAdviceController {

    private final BankAdviceService service;

    public BankAdviceController(BankAdviceService service) {
        this.service = service;
    }

    @GetMapping("/{batchId}/bank-advice")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('payroll.view') "
            + "or hasAuthority('payroll.prepare') "
            + "or hasAuthority('payroll.finalize')"
    )
    public ResponseEntity<BankAdviceService.BankAdvicePreviewResponse> preview(
            @PathVariable long batchId
    ) {
        return ResponseEntity.ok(service.preview(batchId));
    }

    @PostMapping("/{batchId}/bank-advice")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('payroll.finalize')"
    )
    public ResponseEntity<BankAdviceService.BankAdviceRunResponse> generate(
            @PathVariable long batchId,
            @RequestBody(required = false) BankAdviceGenerateRequest request
    ) {
        return ResponseEntity.ok(service.generate(
                batchId,
                request == null ? null : request.bankGroup(),
                request != null && request.regenerate()
        ));
    }

    @GetMapping("/{batchId}/bank-advice/runs")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('payroll.view') "
            + "or hasAuthority('payroll.prepare') "
            + "or hasAuthority('payroll.finalize')"
    )
    public ResponseEntity<List<BankAdviceService.BankAdviceRunResponse>> runs(
            @PathVariable long batchId
    ) {
        return ResponseEntity.ok(service.list(batchId));
    }

    @GetMapping("/bank-advice/runs/{runId}/download")
    @PreAuthorize(
            "hasRole('SYS_ADMIN') "
            + "or hasAuthority('payroll.view') "
            + "or hasAuthority('payroll.prepare') "
            + "or hasAuthority('payroll.finalize')"
    )
    public ResponseEntity<String> download(@PathVariable long runId) {
        BankAdviceService.BankAdviceFileResponse file = service.file(runId);

        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION,
                        "attachment; filename=\"" + file.fileName() + "\"")
                .contentType(MediaType.parseMediaType("text/csv"))
                .body(file.content());
    }

    public record BankAdviceGenerateRequest(
            String bankGroup,
            boolean regenerate
    ) {
    }
}