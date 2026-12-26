package com.xingxing.chat.server;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** 极简 JSON 读写，仅依赖 java.*，以便同一份代码在手机和电脑上运行。 */
public final class Json {
    private Json() {
    }

    public static Object parse(String text) {
        if (text == null || text.trim().isEmpty()) return null;
        Parser parser = new Parser(text);
        Object value = parser.readValue();
        parser.skipWhitespace();
        return value;
    }

    public static Map<String, Object> parseObject(String text) {
        Object value = parse(text);
        if (value instanceof Map) return castMap(value);
        return new LinkedHashMap<>();
    }

    @SuppressWarnings("unchecked")
    public static Map<String, Object> castMap(Object value) {
        return (Map<String, Object>) value;
    }

    @SuppressWarnings("unchecked")
    public static List<Object> castList(Object value) {
        return (List<Object>) value;
    }

    public static String stringify(Object value) {
        StringBuilder builder = new StringBuilder();
        write(builder, value);
        return builder.toString();
    }

    private static void write(StringBuilder builder, Object value) {
        if (value == null) {
            builder.append("null");
        } else if (value instanceof String) {
            writeString(builder, (String) value);
        } else if (value instanceof Boolean) {
            builder.append(value.toString());
        } else if (value instanceof Double || value instanceof Float) {
            double number = ((Number) value).doubleValue();
            if (number == Math.rint(number) && !Double.isInfinite(number)) {
                builder.append((long) number);
            } else {
                builder.append(number);
            }
        } else if (value instanceof Number) {
            builder.append(((Number) value).longValue());
        } else if (value instanceof Map) {
            builder.append('{');
            boolean first = true;
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                if (!first) builder.append(',');
                first = false;
                writeString(builder, String.valueOf(entry.getKey()));
                builder.append(':');
                write(builder, entry.getValue());
            }
            builder.append('}');
        } else if (value instanceof Iterable) {
            builder.append('[');
            boolean first = true;
            for (Object item : (Iterable<?>) value) {
                if (!first) builder.append(',');
                first = false;
                write(builder, item);
            }
            builder.append(']');
        } else if (value instanceof Object[]) {
            builder.append('[');
            Object[] array = (Object[]) value;
            for (int i = 0; i < array.length; i++) {
                if (i > 0) builder.append(',');
                write(builder, array[i]);
            }
            builder.append(']');
        } else {
            writeString(builder, String.valueOf(value));
        }
    }

    private static void writeString(StringBuilder builder, String text) {
        builder.append('"');
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '"': builder.append("\\\""); break;
                case '\\': builder.append("\\\\"); break;
                case '\n': builder.append("\\n"); break;
                case '\r': builder.append("\\r"); break;
                case '\t': builder.append("\\t"); break;
                case '\b': builder.append("\\b"); break;
                case '\f': builder.append("\\f"); break;
                default:
                    if (c < 0x20) {
                        builder.append(String.format("\\u%04x", (int) c));
                    } else {
                        builder.append(c);
                    }
            }
        }
        builder.append('"');
    }

    private static final class Parser {
        private final String text;
        private int pos;

        Parser(String text) {
            this.text = text;
        }

        void skipWhitespace() {
            while (pos < text.length() && Character.isWhitespace(text.charAt(pos))) pos++;
        }

        Object readValue() {
            skipWhitespace();
            if (pos >= text.length()) return null;
            char c = text.charAt(pos);
            if (c == '{') return readObject();
            if (c == '[') return readArray();
            if (c == '"') return readString();
            if (c == 't') { pos += 4; return Boolean.TRUE; }
            if (c == 'f') { pos += 5; return Boolean.FALSE; }
            if (c == 'n') { pos += 4; return null; }
            return readNumber();
        }

        private Map<String, Object> readObject() {
            Map<String, Object> map = new LinkedHashMap<>();
            pos++;
            skipWhitespace();
            if (pos < text.length() && text.charAt(pos) == '}') { pos++; return map; }
            while (pos < text.length()) {
                skipWhitespace();
                String key = readString();
                skipWhitespace();
                if (pos < text.length() && text.charAt(pos) == ':') pos++;
                Object value = readValue();
                map.put(key, value);
                skipWhitespace();
                if (pos < text.length() && text.charAt(pos) == ',') { pos++; continue; }
                if (pos < text.length() && text.charAt(pos) == '}') pos++;
                break;
            }
            return map;
        }

        private List<Object> readArray() {
            List<Object> list = new ArrayList<>();
            pos++;
            skipWhitespace();
            if (pos < text.length() && text.charAt(pos) == ']') { pos++; return list; }
            while (pos < text.length()) {
                list.add(readValue());
                skipWhitespace();
                if (pos < text.length() && text.charAt(pos) == ',') { pos++; continue; }
                if (pos < text.length() && text.charAt(pos) == ']') pos++;
                break;
            }
            return list;
        }

        private String readString() {
            StringBuilder builder = new StringBuilder();
            if (pos < text.length() && text.charAt(pos) == '"') pos++;
            while (pos < text.length()) {
                char c = text.charAt(pos++);
                if (c == '"') break;
                if (c != '\\') { builder.append(c); continue; }
                if (pos >= text.length()) break;
                char escaped = text.charAt(pos++);
                switch (escaped) {
                    case 'n': builder.append('\n'); break;
                    case 'r': builder.append('\r'); break;
                    case 't': builder.append('\t'); break;
                    case 'b': builder.append('\b'); break;
                    case 'f': builder.append('\f'); break;
                    case 'u':
                        if (pos + 4 <= text.length()) {
                            builder.append((char) Integer.parseInt(text.substring(pos, pos + 4), 16));
                            pos += 4;
                        }
                        break;
                    default: builder.append(escaped);
                }
            }
            return builder.toString();
        }

        private Object readNumber() {
            int start = pos;
            boolean decimal = false;
            while (pos < text.length()) {
                char c = text.charAt(pos);
                if (c == '-' || c == '+' || (c >= '0' && c <= '9')) {
                    pos++;
                } else if (c == '.' || c == 'e' || c == 'E') {
                    decimal = true;
                    pos++;
                } else {
                    break;
                }
            }
            String number = text.substring(start, pos);
            if (number.isEmpty()) return null;
            try {
                return decimal ? (Object) Double.valueOf(number) : (Object) Long.valueOf(number);
            } catch (NumberFormatException error) {
                return null;
            }
        }
    }
}
