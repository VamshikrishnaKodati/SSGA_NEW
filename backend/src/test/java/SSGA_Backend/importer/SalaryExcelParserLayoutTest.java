package SSGA_Backend.importer;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.ByteArrayOutputStream;

import org.apache.poi.ss.usermodel.Row;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

/**
 * Checks the two layouts the importer must tell apart: LONG (one row per
 * employee-component) and WIDE (one column per component).
 */
class SalaryExcelParserLayoutTest {

    private final SalaryExcelParser parser = new SalaryExcelParser();

    private MockMultipartFile workbook(java.util.function.Consumer<Sheet> rows) throws Exception {
        try (XSSFWorkbook wb = new XSSFWorkbook(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            rows.accept(wb.createSheet("SALARY"));
            wb.write(out);
            return new MockMultipartFile(
                    "salary.xlsx", "salary.xlsx",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    out.toByteArray());
        }
    }

    @Test
    void longLayoutIsDetectedAndMapsComponentCodeAndAmount() throws Exception {
        MockMultipartFile file = workbook(sheet -> {
            String[] headers = {"HRMS_ID", "EMPLOYEE_NAME", "DIVISION", "COMPONENT_CODE", "CATEGORY", "AMOUNT"};
            Row header = sheet.createRow(0);
            for (int i = 0; i < headers.length; i++) {
                header.createCell(i).setCellValue(headers[i]);
            }
            String[][] data = {
                    {"HR001", "Anil", "DIV_OM_01", "BASIC_PAY", "EARNING", "50000"},
                    {"HR001", "Anil", "DIV_OM_01", "HRA", "EARNING", "20000"},
            };
            for (int r = 0; r < data.length; r++) {
                Row row = sheet.createRow(r + 1);
                for (int c = 0; c < data[r].length; c++) {
                    row.createCell(c).setCellValue(data[r][c]);
                }
            }
        });

        SalaryImportPreview preview = parser.parse(file);

        assertEquals("LONG", preview.getLayoutType(),
                "headers=" + preview.getHeaders() + " mappings=" + preview.getSuggestedMappings());
        assertEquals(2, preview.getTotalRows());

        @SuppressWarnings("unchecked")
        var mappings = (java.util.Map<String, Object>) preview.getSuggestedMappings();
        assertEquals("COMPONENT_CODE", mappings.get("componentCode"));
        assertEquals("AMOUNT", mappings.get("amount"));
        assertEquals("HRMS_ID", mappings.get("hrmsId"));
    }

    @Test
    void wideLayoutIsDetectedAndMapsComponentColumns() throws Exception {
        MockMultipartFile file = workbook(sheet -> {
            String[] headers = {
                    "HRMS_ID", "EMPLOYEE_NAME", "DIVISION", "BASIC_PAY", "DA", "HRA", "GPF_EPF", "INCOME_TAX"
            };
            Row header = sheet.createRow(0);
            for (int i = 0; i < headers.length; i++) {
                header.createCell(i).setCellValue(headers[i]);
            }
            Object[][] data = {
                    {"HR001", "Anil", "DIV_OM_01", 50000, 16200, 20000, 5000, 3000},
                    {"HR002", "Sunita", "DIV_OM_01", 60000, 19440, 24000, 6000, 4200},
            };
            for (int r = 0; r < data.length; r++) {
                Row row = sheet.createRow(r + 1);
                for (int c = 0; c < data[r].length; c++) {
                    if (data[r][c] instanceof Number n) {
                        row.createCell(c).setCellValue(n.doubleValue());
                    } else {
                        row.createCell(c).setCellValue((String) data[r][c]);
                    }
                }
            }
        });

        SalaryImportPreview preview = parser.parse(file);

        assertEquals("WIDE", preview.getLayoutType());
        assertEquals(2, preview.getTotalRows());

        @SuppressWarnings("unchecked")
        var mappings = (java.util.Map<String, Object>) preview.getSuggestedMappings();
        @SuppressWarnings("unchecked")
        var componentColumns = (java.util.Map<String, String>) mappings.get("componentColumns");

        assertTrue(componentColumns.containsKey("BASIC_PAY"), "BASIC_PAY must be mapped");
        assertTrue(componentColumns.containsKey("HRA"), "HRA must be mapped");
        assertTrue(componentColumns.containsKey("INCOME_TAX"), "INCOME_TAX must be mapped");
        // A computed total column is not a component and must not be imported as one
        assertFalse(componentColumns.containsKey("TOTAL_DEDUCTIONS"));
        assertFalse(mappings.containsKey("componentCode"), "wide layout has no component code column");
    }

    @Test
    void longLayoutWinsWhenComponentCodeAndAmountAreBothPresent() throws Exception {
        // A sheet that has both shapes must not be read as WIDE, because the
        // component code column is the explicit signal.
        MockMultipartFile file = workbook(sheet -> {
            String[] headers = {"HRMS_ID", "EMPLOYEE_NAME", "BASIC_PAY", "HRA", "COMPONENT_CODE", "AMOUNT"};
            Row header = sheet.createRow(0);
            for (int i = 0; i < headers.length; i++) {
                header.createCell(i).setCellValue(headers[i]);
            }
            Row row = sheet.createRow(1);
            row.createCell(0).setCellValue("HR001");
            row.createCell(1).setCellValue("Anil");
            row.createCell(2).setCellValue(50000);
            row.createCell(3).setCellValue(20000);
            row.createCell(4).setCellValue("HRA");
            row.createCell(5).setCellValue(20000);
        });

        SalaryImportPreview preview = parser.parse(file);

        assertEquals("LONG", preview.getLayoutType());
    }
}