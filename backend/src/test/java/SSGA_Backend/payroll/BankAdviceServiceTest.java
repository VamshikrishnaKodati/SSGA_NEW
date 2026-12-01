package SSGA_Backend.payroll;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.math.BigDecimal;
import java.util.Map;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import SSGA_Backend.security.RlsContext;
import SSGA_Backend.support.FakeJdbcTemplate;

class BankAdviceServiceTest {

    @Test
    void anSbiIfscRoutesToTheIntraBankFile() {
        assertEquals(BankAdviceService.SBI_INTRA,
                BankAdviceService.groupFor("123456789012", "SBIN0001234", "State Bank of India"));
    }

    @Test
    void anyOtherIfscRoutesToTheInterbankFile() {
        assertEquals(BankAdviceService.INTERBANK,
                BankAdviceService.groupFor("123456789012", "HDFC0001234", "HDFC Bank"));
    }

    @Test
    void aStateBankNameRoutesToTheIntraBankFileEvenWithoutAnSbiIfsc() {
        assertEquals(BankAdviceService.SBI_INTRA,
                BankAdviceService.groupFor("123456789012", "XXXX0001234", "State Bank of India"));
    }

    @Test
    void aRowWithNoBankDetailsIsExcludedRatherThanGuessed() {
        // Guessing a bank group for an employee with no account would put money
        // in a file the bank cannot credit; the run must refuse instead.
        assertEquals("MISSING", BankAdviceService.groupFor(null, null, null));
        assertEquals("MISSING", BankAdviceService.groupFor("123456789012", "  ", "HDFC Bank"));
        assertEquals("MISSING", BankAdviceService.groupFor("  ", "SBIN0001234", null));
    }

    @Test
    void listingRunsHidesSupersededFilesSoOnlyTheLiveExportIsDownloadable() {
        // Regenerating keeps the old row for audit but marks it superseded. If
        // list() returned it, an operator could hand the bank a replaced file.
        FakeJdbcTemplate jdbc = new FakeJdbcTemplate();
        BankAdviceService service = new BankAdviceService(
                jdbc, mock(RlsContext.class), mock(PayrollBatchService.class));

        service.list(15L);

        assertTrue(
                jdbc.executedSqlContaining("superseded_at IS NULL"),
                "list() must exclude superseded runs");
    }

    @Test
    void aSecondBankGroupCanBeExportedAlongsideTheFirst() {
        // Each file covers only its own group, so the first export cannot be
        // required to equal the whole batch. It is compared against what the
        // other groups already pay.
        FakeJdbcTemplate jdbc = new FakeJdbcTemplate();
        jdbc.row("FROM public.salary_transactions st", Map.of(
                "hrms_id_snapshot", "QA3002",
                "name_snapshot", "Test Employee",
                "employee_code", "QA_BANK_002",
                "bank_account_no", "50100987654321",
                "ifsc_code", "HDFC0004321",
                "net_salary", new BigDecimal("45000.00"),
                "bank_name", "HDFC Bank"
        ));
        jdbc.row("SELECT bank_group, total_amount", Map.of(
                "bank_group", BankAdviceService.SBI_INTRA,
                "total_amount", new BigDecimal("30000.00")
        ));
        jdbc.answer("INSERT INTO public.bank_advice_runs", 99L);
        jdbc.answer("SELECT app.current_user_id()", 1L);

        BankAdviceService service = service(jdbc, new BigDecimal("75000.00"));

        var run = service.generate(16L, "INTERBANK", false);

        assertEquals(1, run.rowCount());
        assertEquals(0, new BigDecimal("45000.00").compareTo(run.totalAmount()));
        assertTrue(
                jdbc.executedSqlContaining("INSERT INTO public.bank_advice_runs"),
                "the second group must be written, not refused");
    }

    @Test
    void aFileThatWouldOverpayTheBatchIsRefusedWithoutTouchingTheLiveOne() {
        FakeJdbcTemplate jdbc = new FakeJdbcTemplate();
        jdbc.row("FROM public.salary_transactions st", Map.of(
                "hrms_id_snapshot", "QA3002",
                "name_snapshot", "Test Employee",
                "employee_code", "QA_BANK_002",
                "bank_account_no", "50100987654321",
                "ifsc_code", "HDFC0004321",
                "net_salary", new BigDecimal("50000.00"),
                "bank_name", "HDFC Bank"
        ));
        jdbc.row("SELECT bank_group, total_amount", Map.of(
                "bank_group", BankAdviceService.SBI_INTRA,
                "total_amount", new BigDecimal("30000.00")
        ));

        BankAdviceService service = service(jdbc, new BigDecimal("75000.00"));

        ResponseStatusException ex = assertThrows(
                ResponseStatusException.class,
                () -> service.generate(16L, "INTERBANK", false));

        assertEquals(HttpStatus.CONFLICT, ex.getStatusCode());
        assertTrue(ex.getReason().contains("would exceed"));

        assertFalse(
                jdbc.executedSqlContaining("INSERT INTO public.bank_advice_runs"),
                "a refused file must not be written");
        assertFalse(
                jdbc.executedSqlContaining("UPDATE public.bank_advice_runs"),
                "a refused file must not supersede the live one");
    }

    @Test
    void listingRunsChecksTheBatchScopeSoOneDivisionCannotEnumerateAnother() {
        // bank_advice_runs has no row level security, so the batch is the only
        // boundary. Without this check any division could list any other's files.
        FakeJdbcTemplate jdbc = new FakeJdbcTemplate();
        PayrollBatchService batchService = mock(PayrollBatchService.class);
        when(batchService.getBatch(99L)).thenThrow(
                new ResponseStatusException(HttpStatus.NOT_FOUND));

        BankAdviceService service = new BankAdviceService(
                jdbc, mock(RlsContext.class), batchService);

        assertThrows(ResponseStatusException.class, () -> service.list(99L));
        assertFalse(
                jdbc.executedSqlContaining("FROM public.bank_advice_runs"),
                "the run list must not be read before the batch is authorized");
    }

    @Test
    void downloadingARunChecksTheScopeOfTheBatchThatOwnsIt() {
        FakeJdbcTemplate jdbc = new FakeJdbcTemplate();
        jdbc.row("FROM public.bank_advice_runs", Map.of(
                "file_name", "bank-advice-30-sbi_intra.csv",
                "content", "employee_code,hrms_id\nQA30001,QA30001",
                "checksum", "abc123",
                "payroll_batch_id", 30L
        ));

        PayrollBatchService batchService = mock(PayrollBatchService.class);
        when(batchService.getBatch(30L)).thenThrow(
                new ResponseStatusException(HttpStatus.NOT_FOUND));

        BankAdviceService service = new BankAdviceService(
                jdbc, mock(RlsContext.class), batchService);

        assertThrows(ResponseStatusException.class, () -> service.file(7L));
    }

    @Test
    void aSupersededFileCannotBeDownloadedByRunId() {
        // list() hides superseded rows, but file(runId) takes an id directly, so a
        // replaced file stayed downloadable until the query filtered on it.
        FakeJdbcTemplate jdbc = new FakeJdbcTemplate();
        PayrollBatchService batchService = mock(PayrollBatchService.class);

        BankAdviceService service = new BankAdviceService(
                jdbc, mock(RlsContext.class), batchService);

        assertThrows(ResponseStatusException.class, () -> service.file(7L));
        assertTrue(
                jdbc.executedSqlContaining("WHERE id = ? AND superseded_at IS NULL"),
                "a superseded file must not be downloadable by run id");
    }

    private static BankAdviceService service(FakeJdbcTemplate jdbc, BigDecimal netTotal) {
        PayrollBatchService batchService = mock(PayrollBatchService.class);
        PayrollBatchDetailResponse batch = mock(PayrollBatchDetailResponse.class);
        when(batch.status()).thenReturn("FINALIZED");
        when(batch.netTotal()).thenReturn(netTotal);
        when(batchService.getBatch(16L)).thenReturn(batch);

        return new BankAdviceService(jdbc, mock(RlsContext.class), batchService);
    }
}