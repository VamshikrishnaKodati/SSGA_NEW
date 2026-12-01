package SSGA_Backend.importer;

import java.time.LocalDate;
import java.util.*;
import org.apache.poi.ss.usermodel.DataFormatter;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import SSGA_Backend.security.RlsContext;
import tools.jackson.databind.json.JsonMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ImportWideRowsTest {
    private final ImportJobSheetValidationService service = new ImportJobSheetValidationService(mock(JdbcTemplate.class),mock(RlsContext.class),JsonMapper.builder().build(),"");
    @Test void synthetic115RowWideWorkbookPreserves101HrmsAnd14BlanksWithoutInventingIds() throws Exception {
        try (var workbook = new XSSFWorkbook()) {
            var sheet=workbook.createSheet("Data");
            sheet.createRow(0);
            for(int n=0;n<115;n++) {
                var row=sheet.createRow(n+1);
                row.createCell(0).setCellValue("SYNTH-"+n);
                if(n<101) row.createCell(1).setCellValue(Integer.toString(2000+n));
                row.createCell(2).setCellValue("100.25");
                row.createCell(3).setCellValue("10.05");
                row.createCell(4).setCellValue("90.20");
                row.createCell(5).setCellValue("TEMP_ID_ASSIGNED T-9999");
            }
            List<?> rows=ReflectionTestUtils.invokeMethod(service,"readRows",sheet,0,Map.of("Code",0,"HRMS",1,"Basic",2,"Other",3,"Net",4),Map.of("employeeCode","Code","hrmsId","HRMS","net","Net"),new DataFormatter(),LocalDate.of(2026,10,1),Map.of("BASIC","Basic","OTHER","Other"));
            assertNotNull(rows);
            assertEquals(230,rows.size());
            assertEquals(101,rows.stream().filter(r->ReflectionTestUtils.getField(r,"hrmsId")!=null).map(r->ReflectionTestUtils.getField(r,"rowNumber")).distinct().count());
            assertEquals(115,rows.stream().map(r->ReflectionTestUtils.getField(r,"rowNumber")).distinct().count());
            assertTrue(rows.stream().allMatch(r->((List<?>)ReflectionTestUtils.getField(r,"issues")).isEmpty()));
        }
    }
    @Test void formulaAndExcessPrecisionAmountsAreRejectedWhileBlankCategoryIsOptional() throws Exception {
        try(var workbook=new XSSFWorkbook()) {
            var sheet=workbook.createSheet("Data"); sheet.createRow(0);
            var first=sheet.createRow(1);first.createCell(0).setCellValue("E1");first.createCell(1).setCellFormula("1+1");
            var second=sheet.createRow(2);second.createCell(0).setCellValue("E2");second.createCell(1).setCellValue("12.345");
            List<?> rows=ReflectionTestUtils.invokeMethod(service,"readRows",sheet,0,Map.of("Code",0,"Basic",1),Map.of("employeeCode","Code"),new DataFormatter(),LocalDate.of(2026,10,1),Map.of("BASIC","Basic"));
            assertNotNull(rows);assertEquals(2,rows.size());
            assertTrue(rows.stream().allMatch(r->!((List<?>)ReflectionTestUtils.getField(r,"issues")).isEmpty()));
        }
    }
}
