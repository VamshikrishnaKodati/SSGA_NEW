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
            Set<String> required = new HashSet<>();
            for (var requirement : contract.path("groups")) {
                if (requirement.has("layout") && !requirement.get("layout").asText().equals(wide ? "WIDE" : "LONG")) continue;
                for (var choice : requirement.path("choices")) for (var token : choice) {
                    if (!token.asText().startsWith("$")) required.add(token.asText());
                }
            }
            Set<String> totals = Set.of("gross", "totalDeductions", "net");
            String[] groups = {"Required or defaultable", "Optional employee details", "Salary components", "Reconciliation only"};
            short[] colors = {org.apache.poi.ss.usermodel.IndexedColors.LIGHT_GREEN.getIndex(),
                org.apache.poi.ss.usermodel.IndexedColors.GREY_25_PERCENT.getIndex(),
                org.apache.poi.ss.usermodel.IndexedColors.LIGHT_CORNFLOWER_BLUE.getIndex(),
                org.apache.poi.ss.usermodel.IndexedColors.LIGHT_YELLOW.getIndex()};
            var drawing = data.createDrawingPatriarch();
            for (int group = 0; group < groups.length; group++) {
                int first = column;
                var style = workbook.createCellStyle();
                style.setFillForegroundColor(colors[group]);
                style.setFillPattern(org.apache.poi.ss.usermodel.FillPatternType.SOLID_FOREGROUND);
                style.setWrapText(true);
                var bold = workbook.createFont(); bold.setBold(true); style.setFont(bold);
                List<String> labels = new ArrayList<>();
                for (var field : contract.get("fields")) {
                    String key = field.get("key").asText();
                    int fieldGroup = totals.contains(key) ? 3 : required.contains(key) ? 0 : 1;
                    if (omitted.contains(key) || fieldGroup != group) continue;
                    labels.add(field.get("label").asText());
                }
                if (wide && group == 2) for (var component : components) labels.add(component.get("component_code").toString());
                for (String label : labels) {
                    var cell = header.createCell(column); cell.setCellValue(label); cell.setCellStyle(style);
                    data.setColumnWidth(column, Math.min(32, Math.max(18, label.length() + 2)) * 256);
                    var anchor = workbook.getCreationHelper().createClientAnchor();
                    anchor.setCol1(column); anchor.setRow1(0); anchor.setCol2(column + 3); anchor.setRow2(4);
                    var comment = drawing.createCellComment(anchor);
                    comment.setString(workbook.getCreationHelper().createRichTextString(groups[group]
                        + (group == 3 ? ": compares totals; never map as a salary component." : ": see preparation rules and available SSGA defaults in Instructions.")));
                    cell.setCellComment(comment); column++;
                }
                if (column > first) {
                    String range = org.apache.poi.ss.util.CellReference.convertNumToColString(first) + ":"
                        + org.apache.poi.ss.util.CellReference.convertNumToColString(column - 1);
                    instructions.createRow(line++).createCell(0).setCellValue(groups[group] + " (Data " + range + ")");
                }
            }
            for (var field : contract.get("fields")) if (identifiers.contains(field.get("key").asText())) {
                for (var cell : header) if (cell.getStringCellValue().equals(field.get("label").asText())) {
                    data.setDefaultColumnStyle(cell.getColumnIndex(), text);
                }
            }
            header.setHeightInPoints(36);
            if (column > 0) data.setAutoFilter(new org.apache.poi.ss.util.CellRangeAddress(0, 0, 0, column - 1));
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
