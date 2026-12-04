package SSGA_Backend.reports;

import java.io.ByteArrayOutputStream;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.apache.poi.xssf.usermodel.XSSFWorkbook;
import org.openpdf.text.Document;
import org.openpdf.text.PageSize;
import org.openpdf.text.Phrase;
import org.openpdf.text.Paragraph;
import org.openpdf.text.pdf.PdfPTable;
import org.openpdf.text.pdf.PdfWriter;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.server.ResponseStatusException;

/** Formats already-authorized report rows; never performs its own data lookup. */
public final class ReportExport {
    private ReportExport() { }

    public static String csvField(String value) {
        if (value == null) return "";
        String stripped = value.stripLeading();
        if (!stripped.isEmpty() && "=+-@".indexOf(stripped.charAt(0)) >= 0) value = "'" + value;
        return value.contains(",") || value.contains("\"") || value.contains("\n") || value.contains("\r")
                ? "\"" + value.replace("\"", "\"\"") + "\"" : value;
    }

    public static byte[] render(String title, List<String> headers, List<List<?>> rows, String format) {
        if (rows.size() > 200_000 || headers.isEmpty() || headers.size() > 200
                || (long) rows.size() * headers.size() > 1_000_000) {
            throw new ResponseStatusException(HttpStatus.PAYLOAD_TOO_LARGE, "Narrow the report selection.");
        }
        if (!List.of("csv", "xlsx", "pdf").contains(format)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Choose csv, xlsx or pdf.");
        }
        if (rows.stream().anyMatch(row -> row.size() != headers.size())) throw new IllegalArgumentException("Report column mismatch.");
        try {
            if (format.equals("csv")) {
                StringBuilder text = new StringBuilder();
                text.append(String.join(",", headers.stream().map(ReportExport::csvField).toList())).append("\r\n");
                for (List<?> row : rows) {
                    for (int i = 0; i < headers.size(); i++) {
                        if (i > 0) text.append(',');
                        Object value = row.get(i);
                        text.append(value instanceof Number ? value.toString() : csvField(value == null ? "" : value.toString()));
                    }
                    text.append("\r\n");
                }
                return text.toString().getBytes(StandardCharsets.UTF_8);
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            if (format.equals("xlsx")) {
                try (XSSFWorkbook book = new XSSFWorkbook()) {
                    var sheet = book.createSheet("Report");
                    var header = sheet.createRow(0);
                    for (int i = 0; i < headers.size(); i++) {
                        header.createCell(i).setCellValue(headers.get(i));
                        sheet.setColumnWidth(i, 24 * 256);
                    }
                    var money = book.createCellStyle();
                    money.setDataFormat(book.createDataFormat().getFormat("#,##0.00"));
                    int index = 1;
                    for (List<?> values : rows) {
                        var row = sheet.createRow(index++);
                        for (int i = 0; i < headers.size(); i++) {
                            var cell = row.createCell(i);
                            Object value = values.get(i);
                            if (value instanceof Number number) {
                                cell.setCellValue(number.doubleValue());
                                if (value instanceof BigDecimal) cell.setCellStyle(money);
                            } else cell.setCellValue(value == null ? "" : value.toString());
                        }
                    }
                    sheet.createFreezePane(0, 1);
                    sheet.setAutoFilter(new org.apache.poi.ss.util.CellRangeAddress(0, rows.size(), 0, headers.size()-1));
                    book.write(output);
                }
            } else {
                Document doc = new Document(PageSize.A4.rotate(), 24, 24, 24, 24);
                PdfWriter.getInstance(doc, output);
                doc.open();
                doc.add(new Paragraph(title));
                PdfPTable table = new PdfPTable(headers.size());
                table.setWidthPercentage(100);
                headers.forEach(h -> table.addCell(new Phrase(h)));
                table.setHeaderRows(1);
                for (List<?> row : rows) for (Object value : row) table.addCell(new Phrase(value == null ? "" : value.toString()));
                doc.add(table);
                doc.close();
            }
            return output.toByteArray();
        } catch (java.io.IOException | org.openpdf.text.DocumentException e) {
            throw new IllegalStateException("Unable to format report.", e);
        }
    }

    public static void audit(org.springframework.jdbc.core.JdbcTemplate jdbc, Long wing, Long division, String action, String report) {
        jdbc.queryForObject("""
                SELECT app.write_audit_log(?, 'REPORT', ?::varchar, ?::bigint, ?::bigint,
                    NULL::jsonb, NULL::jsonb, NULL::text, NULL::uuid)
                """, Long.class, action, report, wing, division);
    }

    public static ResponseEntity<byte[]> response(String name, String format, byte[] content) {
        String type = switch (format) {
            case "csv" -> "text/csv; charset=UTF-8";
            case "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case "zip" -> "application/zip";
            default -> "application/pdf";
        };
        return ResponseEntity.ok().header("Content-Type", type)
                .header("Cache-Control", "no-store")
                .header("Content-Disposition", "attachment; filename=\"" + name + "." + format + "\"")
                .body(content);
    }
}
