package SSGA_Backend.importer;

import java.util.*;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Single versioned definition shared with the browser and template generator. */
public final class ImportContract {
    private static final JsonNode ROOT;
    static {
        try (var stream = ImportContract.class.getResourceAsStream("/import-contract.json")) {
            ROOT = JsonMapper.builder().build().readTree(stream);
        } catch (Exception ex) {
            throw new ExceptionInInitializerError(ex);
        }
    }
    private ImportContract() {}
    public static int version() { return ROOT.get("version").asInt(); }
    public static JsonNode definition() { return ROOT; }
    static JsonNode operation(String type) {
        for (var operation : ROOT.get("operations")) {
            if (operation.get("type").asText().equals(type)) return operation;
        }
        throw badRequest("Unsupported import operation: " + type);
    }
    static Set<String> keys(String type, String property) {
        Set<String> keys = new LinkedHashSet<>();
        if (Set.of("SKIP", "REFERENCE_ONLY").contains(type)) return keys;
        for (var field : operation(type).get(property)) keys.add(field.get("key").asText());
        if (property.equals("fields") && operation(type).get("layouts").size() > 1) keys.add("componentColumns");
        return keys;
    }
    static List<String> preparation(String type, String layout) {
        List<String> checklist = new ArrayList<>();
        for (var item : operation(type).get("preparation")) {
            if (!item.has("layout") || item.get("layout").asText().equals(layout)) {
                checklist.add(item.get("message").asText());
            }
        }
        return checklist;
    }

    static void validate(String type, Map<String, ?> columns, Map<String, ?> options) {
        if (Set.of("SKIP", "REFERENCE_ONLY").contains(type)) return;
        var operation = operation(type);
        if (operation.has("available") && !operation.get("available").asBoolean()) throw badRequest(operation.get("guidance").asText());
        String layout = Objects.toString(options.get("layout"), "")
                .trim().toUpperCase(Locale.ROOT);
        if (layout.isEmpty()) layout = columns.containsKey("componentColumns") ? "WIDE" : "LONG";
        var layouts = operation.get("layouts");
        if (layouts.size() > 0) {
            boolean supported = false;
            for (var allowed : layouts) supported |= allowed.asText().equals(layout);
            if (!supported) throw badRequest("Unsupported layout for " + operation.get("label").asText() + ": " + layout);
        }
        if (layout.equals("LONG") && columns.containsKey("componentColumns")) throw badRequest("LONG layout uses componentCode and amount, not wide component columns.");
        if (layout.equals("WIDE") && (columns.containsKey("componentCode") || columns.containsKey("amount"))) throw badRequest("WIDE layout uses component columns; remove LONG componentCode and amount mappings.");
        for (var group : operation.get("groups")) {
            if (group.has("layout") && !group.get("layout").asText().equals(layout)) continue;
            boolean satisfied = false;
            for (var choice : group.get("choices")) {
                boolean complete = true;
                for (var tokenNode : choice) {
                    String token = tokenNode.asText();
                    Object value = token.equals("$components") ? columns.get("componentColumns") : token.startsWith("$") ? options.get(token.substring(1)) : columns.get(token);
                    complete &= value != null && !value.toString().isBlank() && (!(value instanceof Map<?, ?> map) || !map.isEmpty());
                }
                satisfied |= complete;
            }
            if (!satisfied) throw badRequest(group.get("message").asText());
        }
    }
    static void requireVersion(Object version) {
        if (version != null && !Integer.toString(version()).equals(version.toString())) throw badRequest("Import contract changed; review and save the mapping again.");
    }
    private static ResponseStatusException badRequest(String message) { return new ResponseStatusException(HttpStatus.BAD_REQUEST, message); }
}
