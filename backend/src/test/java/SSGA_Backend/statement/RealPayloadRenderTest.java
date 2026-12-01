package SSGA_Backend.statement;

import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Map;

import org.junit.jupiter.api.Test;
import org.openpdf.text.pdf.PdfReader;
import org.openpdf.text.pdf.parser.PdfTextExtractor;

import tools.jackson.databind.json.JsonMapper;

class RealPayloadRenderTest {

    @Test
    void rendersCommittedSyntheticSnapshot() throws Exception {
        try (var input = getClass().getResourceAsStream("/statement-synthetic.json")) {
            Map<?, ?> payload = JsonMapper.builder().build().readValue(input, Map.class);
            byte[] pdf = StatementPdfRenderer.render(payload);
            try (var reader = new PdfReader(pdf)) {
                String text = new PdfTextExtractor(reader).getTextFromPage(1);
                assertTrue(text.contains("Synthetic Employee"));
                assertTrue(text.contains("900.05"));
            }
        }
    }
}
