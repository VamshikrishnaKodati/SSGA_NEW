package SSGA_Backend.importer;

public record ImportJobSummaryResponse(
        long jobId,
        String status,
        String sourceType,
        String fileName,
        int totalRows,
        int validRows,
        int errorRows,
        int warningRows,
        String uploadedAt,
        Long uploadedBy,
        Long submittedBy,
        String submittedAt,
        String approvers,
        boolean returnedForCorrection,
        WorkflowContext workflow,
        String operation
) {
    public record WorkflowContext(
            String periodStart, String periodEnd, String scopeLabel,
            String uploadedByName, String submittedByName,
            Long approvedBy, String approvedByName,
            Long lastActorId, String lastActorName, String lastActedAt
    ) {}
}
