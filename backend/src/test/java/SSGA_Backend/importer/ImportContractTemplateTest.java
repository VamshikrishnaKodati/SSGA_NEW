package SSGA_Backend.importer;

import java.io.ByteArrayInputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import SSGA_Backend.security.RlsContext;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ImportContractTemplateTest {
    @TempDir Path directory;

    @Test void downloadedTemplateKeepsTheSharedChecklistAndBlankTextFormattedData() throws Exception {
        var jdbc = mock(JdbcTemplate.class);
        when(jdbc.queryForList(contains("FROM public.divisions"))).thenReturn(List.of(Map.of("code", "IT-D1", "name", "Synthetic Division 1")));
        when(jdbc.queryForList(contains("FROM public.salary_components"))).thenReturn(List.of(Map.of("component_code", "BASIC", "component_name", "Basic", "category", "EARNING")));
        byte[] bytes = new ImportContractController(jdbc, mock(RlsContext.class))
                .template("EMPLOYEE_MASTER_AND_COMPONENTS", "WIDE").getBody();
        assertNotNull(bytes);
        try (var workbook = new XSSFWorkbook(new ByteArrayInputStream(bytes))) {
            assertEquals(List.of("Instructions", "Data", "Lookups"), java.util.stream.IntStream.range(0, workbook.getNumberOfSheets()).mapToObj(workbook::getSheetName).toList());
            var instructions = workbook.getSheet("Instructions");
            assertEquals("Prepare your workbook", instructions.getRow(1).getCell(0).getStringCellValue());
            int line = 2;
            for (String item : ImportContract.preparation("EMPLOYEE_MASTER_AND_COMPONENTS", "WIDE")) {
                assertEquals(item, instructions.getRow(line++).getCell(0).getStringCellValue());
            }
            var data = workbook.getSheet("Data");
            assertEquals(0, data.getLastRowNum());
            assertEquals(1, data.getPaneInformation().getHorizontalSplitPosition());
            for (var cell : data.getRow(0)) {
                if (cell.getStringCellValue().equals("HRMS ID")) assertEquals("@", data.getColumnStyle(cell.getColumnIndex()).getDataFormatString());
            }
            assertTrue(data.getDataValidations().isEmpty());
            for (var cell : data.getRow(0)) {
                assertNotNull(cell.getCellComment());
                assertTrue(cell.getCellStyle().getFillForegroundColor() > 0);
                if (cell.getStringCellValue().equals("Net Pay")) assertTrue(cell.getCellComment().getString().getString().contains("Reconciliation"));
            }
            assertEquals("IT-D1", workbook.getSheet("Lookups").getRow(1).getCell(0).getStringCellValue());
        }
        Path file = directory.resolve("downloaded.xlsx");
        Files.write(file, bytes);
        var service = new ImportJobAnalysisService(null, null, null, "");
        List<ImportJobAnalysisResponse.SheetAnalysis> sheets = ReflectionTestUtils.invokeMethod(service, "analyzeWorkbook", file);
        assertNotNull(sheets);
        assertEquals("WIDE", sheets.get(1).suggestedLayout());
        assertEquals(List.of("REFERENCE_ONLY", "EMPLOYEE_MASTER_AND_COMPONENTS", "REFERENCE_ONLY"), sheets.stream().map(ImportJobAnalysisResponse.SheetAnalysis::suggestedType).toList());
    }

    @Test void generatedDivisionHeaderAutoMapsWithoutDroppingAmbiguityChecks() {
        var headers = List.of("Division code or name");
        var fields = ColumnMappingCatalog.suggestFields("EMPLOYEE_MASTER_AND_COMPONENTS", headers, Map.of());
        assertEquals("Division code or name", fields.stream().filter(f -> f.field().equals("division")).findFirst().orElseThrow().sourceHeader());
        var ambiguous = ColumnMappingCatalog.suggestFields("EMPLOYEE_MASTER_AND_COMPONENTS", List.of("Division", "Division code or name"), Map.of());
        assertNull(ambiguous.stream().filter(f -> f.field().equals("division")).findFirst().orElseThrow().sourceHeader());
    }

    @Test void aCustomLookupsSheetWithPayrollDataIsNotSilentlySkipped() {
        var service = new ImportJobAnalysisService(null, null, null, "");
        assertNotEquals("REFERENCE_ONLY", service.suggestType("Lookups", List.of("HRMS ID", "Component Code", "Amount")));
    }
}
