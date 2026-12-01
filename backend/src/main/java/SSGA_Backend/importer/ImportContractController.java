package SSGA_Backend.importer;

import java.io.ByteArrayOutputStream;
import java.util.*;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import SSGA_Backend.security.RlsContext;

@RestController
@RequestMapping("/api/import/contract")
@PreAuthorize("hasRole('SYS_ADMIN') or hasAuthority('import.manage') or hasAuthority('salary.manage') or hasAuthority('payroll.prepare') or hasAuthority('employee.create')")
public class ImportContractController {
    private final JdbcTemplate jdbc;
    private final RlsContext rls;
    public ImportContractController(JdbcTemplate jdbc, RlsContext rls) { this.jdbc = jdbc; this.rls = rls; }
    @GetMapping
    public Object definition() { return ImportContract.definition(); }
    @GetMapping("/template")
    @Transactional(transactionManager = "dataSourceTransactionManager", readOnly = true)
    public ResponseEntity<byte[]> template(@RequestParam String operation, @RequestParam(defaultValue="LONG") String layout) throws Exception {
        rls.setCurrentUser();
        var contract = ImportContract.operation(operation);
        if (contract.has("available") && !contract.get("available").asBoolean()) throw new org.springframework.web.server.ResponseStatusException(org.springframework.http.HttpStatus.BAD_REQUEST, contract.get("guidance").asText());
        boolean wide = layout.equalsIgnoreCase("WIDE") && contract.get("layouts").size() > 1;
        var divisions = jdbc.queryForList("SELECT code, name FROM public.divisions WHERE app.can_access_division(id) ORDER BY code");
        var components = jdbc.queryForList("SELECT component_code, component_name, category FROM public.salary_components WHERE status = 'ACTIVE' AND calculation_type <> 'SUMMARY' ORDER BY component_code");
        try (var workbook = new XSSFWorkbook(); var output = new ByteArrayOutputStream()) {
            var instructions = workbook.createSheet("Instructions");
            int line = 0;
            instructions.createRow(line++).createCell(0).setCellValue(contract.get("label").asText() + " - contract v" + ImportContract.version());
            instructions.createRow(line++).createCell(0).setCellValue("Prepare your workbook");
            for (String item : ImportContract.preparation(operation, wide ? "WIDE" : "LONG")) {
                instructions.createRow(line++).createCell(0).setCellValue(item);
            }
            for (var note : ImportContract.definition().get("preparationNotes")) {
                instructions.createRow(line++).createCell(0).setCellValue(note.asText());
            }
            instructions.createRow(line++).createCell(0).setCellValue(ImportContract.definition().get("afterUpload").asText());
            instructions.createRow(line++).createCell(0).setCellValue("No internal Division IDs required. Use authorized Division code/name from Lookups. Resolve ambiguous names with an exact code.");
            instructions.createRow(line++).createCell(0).setCellValue("Amounts: decimal, at most 2 fractional digits. No formulas or macros. Blank optional values are ignored; supplied values must be valid.");
            instructions.createRow(line++).createCell(0).setCellValue("Keep Instructions and Lookups in the workbook; SSGA recognizes them as reference sheets. Enter records on Data and choose " + (wide ? "WIDE" : "LONG") + " layout for Data.");
            instructions.setColumnWidth(0, 110 * 256);
            var wrapped = workbook.createCellStyle();
            wrapped.setWrapText(true);
            for (var instructionRow : instructions) {
                instructionRow.getCell(0).setCellStyle(wrapped);
                instructionRow.setHeightInPoints(42);
            }
            var data = workbook.createSheet("Data");
            var text = workbook.createCellStyle();
            text.setDataFormat(workbook.createDataFormat().getFormat("@"));
            Set<String> identifiers = Set.of("employeeCode", "hrmsId", "aadhaar", "pan", "contact", "email", "pf", "nps", "gpf", "bankAccount", "ifscCode");
            var header = data.createRow(0);
            int column = 0;
            Set<String> omitted = new HashSet<>(Set.of("divisionId", "transactionStatus", "componentName", "category"));
            if (wide) omitted.addAll(Set.of("componentCode", "amount"));
            for (var field : contract.get("fields")) if (!omitted.contains(field.get("key").asText())) {
                if (identifiers.contains(field.get("key").asText())) data.setDefaultColumnStyle(column, text);
                header.createCell(column++).setCellValue(field.get("label").asText());
            }
            if (wide) for (var component : components) header.createCell(column++).setCellValue(component.get("component_code").toString());
            data.createFreezePane(0, 1);
            var lookups = workbook.createSheet("Lookups");
            lookups.createRow(0).createCell(0).setCellValue("Division code | name (authorized scope only)");
            int row = 1;
            for (var division : divisions) { var current = lookups.createRow(row++); current.createCell(0).setCellValue(Objects.toString(division.get("code"), "")); current.createCell(1).setCellValue(Objects.toString(division.get("name"), "")); }
            row++;
            lookups.createRow(row++).createCell(0).setCellValue("Approved component code | name | category");
            for (var component : components) { var current = lookups.createRow(row++); current.createCell(0).setCellValue(component.get("component_code").toString()); current.createCell(1).setCellValue(Objects.toString(component.get("component_name"), "")); current.createCell(2).setCellValue(Objects.toString(component.get("category"), "")); }
            workbook.setActiveSheet(0);
            workbook.write(output);
            return ResponseEntity.ok().header("Content-Disposition", "attachment; filename=ssga-import-v" + ImportContract.version() + ".xlsx").contentType(org.springframework.http.MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).body(output.toByteArray());
        }
    }
}
