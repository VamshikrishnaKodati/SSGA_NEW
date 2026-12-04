package SSGA_Backend.reports;

import static org.junit.jupiter.api.Assertions.*;
import java.io.ByteArrayInputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.openpdf.text.pdf.PdfReader;
import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

class ReportExportTest {
    private final List<String> headers = List.of("Employee", "Amount");
    private final List<List<?>> rows = List.of(List.of("=HYPERLINK(\"bad\")", new BigDecimal("1000.05")),
            List.of("A,\nB", new BigDecimal("0.10")));

    @Test void csvNeutralizesFormulasAndPreservesQuotedNewlines() {
        String csv = new String(ReportExport.render("Test", headers, rows, "csv"), StandardCharsets.UTF_8);
        assertTrue(csv.contains("'=HYPERLINK"));
        assertTrue(csv.contains("\"A,\nB\",0.10"));
        assertEquals("' \t=1", ReportExport.csvField(" \t=1"));
        assertEquals("'@SUM(1)", ReportExport.csvField("@SUM(1)"));
    }

    @Test void xlsxUsesStringCellsForUntrustedTextAndNumericAmounts() throws Exception {
        try (var book = new XSSFWorkbook(new ByteArrayInputStream(ReportExport.render("Test", headers, rows, "xlsx")))) {
            var sheet = book.getSheetAt(0);
            assertEquals(org.apache.poi.ss.usermodel.CellType.STRING, sheet.getRow(1).getCell(0).getCellType());
            assertEquals(1000.05, sheet.getRow(1).getCell(1).getNumericCellValue());
            assertEquals(2, sheet.getLastRowNum());
            assertTrue(sheet.getPaneInformation().isFreezePane());
        }
    }

    @Test void pdfIsReadableAndUnsupportedFormatIsRejected() throws Exception {
        var reader = new PdfReader(ReportExport.render("Test", headers, rows, "pdf"));
        try { assertEquals(1, reader.getNumberOfPages()); } finally { reader.close(); }
        assertThrows(ResponseStatusException.class, () -> ReportExport.render("Test", headers, rows, "html"));
        assertThrows(IllegalArgumentException.class, () -> ReportExport.render("Test", headers, List.of(List.of("one")), "csv"));
    }
}
