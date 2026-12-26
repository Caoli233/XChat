package com.xingxing.chat.server;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.UnsupportedEncodingException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * XChat 内置服务器的数据层。
 * 只使用 java.* 与 javax.crypto，数据以 JSON 行形式保存在手机应用私有目录，
 * 同一份代码可以在电脑上直接运行做测试。
 */
public final class Store {

    public static final class ApiException extends Exception {
        public final int status;

        public ApiException(int status, String message) {
            super(message);
            this.status = status;
        }
    }

    public static final class User {
        public long id;
        public String username;
        public String nickname;
        public String salt;
        public String hash;
        public String createdAt;
    }

    public static final class Message {
        public long id;
        public long senderId;
        public long recipientId;
        public String text;
        public String clientId;
        public String createdAt;
        public String readAt;
    }

    private static final int PBKDF2_ITERATIONS = 60000;
    private static final int MAX_MESSAGE_LENGTH = 2000;

    private final File dir;
    private final File usersFile;
    private final File messagesFile;
    private final File contactsFile;
    private final File sessionsFile;

    private final List<User> users = new ArrayList<>();
    private final Map<Long, User> usersById = new HashMap<>();
    private final Map<String, User> usersByUsername = new HashMap<>();
    private final List<Message> messages = new ArrayList<>();
    private final Set<String> contactKeys = new HashSet<>();
    private final List<String[]> contactRows = new ArrayList<>();
    private final Map<String, Long> sessions = new HashMap<>();
    private final SecureRandom random = new SecureRandom();

    private long nextUserId = 1;
    private long nextMessageId = 1;

    public Store(File directory) throws IOException {
        this.dir = directory;
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("无法创建数据目录");
        usersFile = new File(dir, "users.jsonl");
        messagesFile = new File(dir, "messages.jsonl");
        contactsFile = new File(dir, "contacts.jsonl");
        sessionsFile = new File(dir, "sessions.jsonl");
        load();
    }

    public static String now() {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date());
    }

    /* ----------------------------- 持久化 ----------------------------- */

    private void load() throws IOException {
        for (String line : readLines(usersFile)) {
            Map<String, Object> row = Json.parseObject(line);
            User user = new User();
            user.id = longValue(row.get("id"));
            user.username = stringValue(row.get("username"));
            user.nickname = stringValue(row.get("nickname"));
            user.salt = stringValue(row.get("salt"));
            user.hash = stringValue(row.get("hash"));
            user.createdAt = stringValue(row.get("createdAt"));
            if (user.id <= 0 || user.username == null) continue;
            users.add(user);
            usersById.put(user.id, user);
            usersByUsername.put(user.username.toLowerCase(Locale.ROOT), user);
            if (user.id >= nextUserId) nextUserId = user.id + 1;
        }
        for (String line : readLines(messagesFile)) {
            Map<String, Object> row = Json.parseObject(line);
            Message message = new Message();
            message.id = longValue(row.get("id"));
            message.senderId = longValue(row.get("senderId"));
            message.recipientId = longValue(row.get("recipientId"));
            message.text = stringValue(row.get("text"));
            message.clientId = stringValue(row.get("clientId"));
            message.createdAt = stringValue(row.get("createdAt"));
            message.readAt = stringValue(row.get("readAt"));
            if (message.id <= 0 || message.text == null) continue;
            messages.add(message);
            if (message.id >= nextMessageId) nextMessageId = message.id + 1;
        }
        for (String line : readLines(contactsFile)) {
            Map<String, Object> row = Json.parseObject(line);
            long userId = longValue(row.get("userId"));
            long contactId = longValue(row.get("contactId"));
            if (userId <= 0 || contactId <= 0) continue;
            String key = userId + ":" + contactId;
            if (contactKeys.add(key)) {
                contactRows.add(new String[]{String.valueOf(userId), String.valueOf(contactId)});
            }
        }
        for (String line : readLines(sessionsFile)) {
            Map<String, Object> row = Json.parseObject(line);
            String token = stringValue(row.get("token"));
            long userId = longValue(row.get("userId"));
            if (token != null && userId > 0) sessions.put(token, userId);
        }
        Collections.sort(messages, new Comparator<Message>() {
            @Override
            public int compare(Message left, Message right) {
                return Long.compare(left.id, right.id);
            }
        });
    }

    private static List<String> readLines(File file) throws IOException {
        List<String> lines = new ArrayList<>();
        if (!file.exists()) return lines;
        BufferedReader reader = null;
        try {
            reader = new BufferedReader(new InputStreamReader(new FileInputStream(file), "UTF-8"));
            String line;
            while ((line = reader.readLine()) != null) {
                if (!line.trim().isEmpty()) lines.add(line);
            }
        } finally {
            if (reader != null) reader.close();
        }
        return lines;
    }

    private void appendLine(File file, String line) throws IOException {
        BufferedWriter writer = null;
        try {
            writer = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(file, true), "UTF-8"));
            writer.write(line);
            writer.write('\n');
            writer.flush();
        } finally {
            if (writer != null) writer.close();
        }
    }

    private void rewriteAll() {
        try {
            rewrite(usersFile, users.size(), new LineWriter() {
                public void write(LineSink sink, int index) throws IOException {
                    sink.write(Json.stringify(userJson(users.get(index))));
                }
            });
            rewrite(messagesFile, messages.size(), new LineWriter() {
                public void write(LineSink sink, int index) throws IOException {
                    sink.write(Json.stringify(messageJson(messages.get(index))));
                }
            });
            rewrite(contactsFile, contactRows.size(), new LineWriter() {
                public void write(LineSink sink, int index) throws IOException {
                    String[] row = contactRows.get(index);
                    Map<String, Object> map = new LinkedHashMap<>();
                    map.put("userId", Long.valueOf(row[0]));
                    map.put("contactId", Long.valueOf(row[1]));
                    sink.write(Json.stringify(map));
                }
            });
            final List<Map.Entry<String, Long>> sessionRows = new ArrayList<>(sessions.entrySet());
            rewrite(sessionsFile, sessionRows.size(), new LineWriter() {
                public void write(LineSink sink, int index) throws IOException {
                    Map.Entry<String, Long> entry = sessionRows.get(index);
                    Map<String, Object> map = new LinkedHashMap<>();
                    map.put("token", entry.getKey());
                    map.put("userId", entry.getValue());
                    sink.write(Json.stringify(map));
                }
            });
        } catch (IOException error) {
            // 重写失败不影响内存数据，下次启动会从追加日志恢复。
        }
    }

    private interface LineWriter {
        void write(LineSink sink, int index) throws IOException;
    }

    private interface LineSink {
        void write(String line) throws IOException;
    }

    private void rewrite(File file, int count, LineWriter writer) throws IOException {
        File temp = new File(file.getParentFile(), file.getName() + ".tmp");
        BufferedWriter out = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(temp), "UTF-8"));
        try {
            for (int i = 0; i < count; i++) {
                final BufferedWriter target = out;
                writer.write(new LineSink() {
                    public void write(String line) throws IOException {
                        target.write(line);
                        target.write('\n');
                    }
                }, i);
            }
            out.flush();
        } finally {
            out.close();
        }
        if (file.exists() && !file.delete()) throw new IOException("无法替换数据文件");
        if (!temp.renameTo(file)) throw new IOException("无法保存数据文件");
    }

    private Map<String, Object> userJson(User user) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("id", Long.valueOf(user.id));
        map.put("username", user.username);
        map.put("nickname", user.nickname);
        map.put("salt", user.salt);
        map.put("hash", user.hash);
        map.put("createdAt", user.createdAt);
        return map;
    }

    private Map<String, Object> messageJson(Message message) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("id", Long.valueOf(message.id));
        map.put("senderId", Long.valueOf(message.senderId));
        map.put("recipientId", Long.valueOf(message.recipientId));
        map.put("text", message.text);
        map.put("clientId", message.clientId);
        map.put("createdAt", message.createdAt);
        map.put("readAt", message.readAt);
        return map;
    }

    /* ----------------------------- 账号 ----------------------------- */

    public synchronized Map<String, Object> publicUser(User user) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("id", Long.valueOf(user.id));
        map.put("username", user.username);
        map.put("nickname", user.nickname);
        map.put("createdAt", user.createdAt);
        return map;
    }

    public synchronized int userCount() {
        return users.size();
    }

    public synchronized User findUser(long id) {
        return usersById.get(id);
    }

    public synchronized User register(String username, String nickname, String password,
                                      String inviteCode, String requiredInvite,
                                      int maxUsers, boolean autoFriend) throws ApiException {
        String name = username == null ? "" : username.trim().toLowerCase(Locale.ROOT);
        String display = nickname == null ? "" : nickname.trim();
        String secret = password == null ? "" : password;
        if (requiredInvite != null && !requiredInvite.isEmpty()) {
            if (inviteCode == null || !constantTimeEquals(inviteCode.trim(), requiredInvite)) {
                throw new ApiException(403, "邀请码不正确，请向管理员索取");
            }
        }
        if (maxUsers > 0 && users.size() >= maxUsers) {
            throw new ApiException(403, "这个服务器的账号名额已满（上限 " + maxUsers + " 个）");
        }
        if (!name.matches("[a-z0-9_]{3,20}")) {
            throw new ApiException(400, "用户名需为 3–20 位字母、数字或下划线");
        }
        if (display.isEmpty() || display.codePointCount(0, display.length()) > 20) {
            throw new ApiException(400, "昵称需为 1–20 个字符");
        }
        if (secret.length() < 6 || secret.length() > 128) {
            throw new ApiException(400, "密码需为 6–128 位");
        }
        if (usersByUsername.containsKey(name)) {
            throw new ApiException(409, "这个用户名已被注册");
        }
        byte[] saltBytes = new byte[16];
        random.nextBytes(saltBytes);
        User user = new User();
        user.id = nextUserId++;
        user.username = name;
        user.nickname = display;
        user.salt = hex(saltBytes);
        try {
            user.hash = hashPassword(secret, saltBytes);
        } catch (Exception error) {
            throw new ApiException(500, "密码加密失败");
        }
        user.createdAt = now();
        users.add(user);
        usersById.put(user.id, user);
        usersByUsername.put(name, user);
        try {
            appendLine(usersFile, Json.stringify(userJson(user)));
        } catch (IOException error) {
            throw new ApiException(500, "保存账号失败");
        }
        if (autoFriend) {
            for (User other : new ArrayList<>(users)) {
                if (other.id == user.id) continue;
                addContactInternal(user.id, other.id);
                addContactInternal(other.id, user.id);
            }
        }
        return user;
    }

    public synchronized User login(String username, String password) throws ApiException {
        String name = username == null ? "" : username.trim().toLowerCase(Locale.ROOT);
        User user = usersByUsername.get(name);
        if (user == null) throw new ApiException(401, "用户名或密码不正确");
        boolean matched;
        try {
            matched = constantTimeEquals(hashPassword(password == null ? "" : password, unhex(user.salt)), user.hash);
        } catch (Exception error) {
            matched = false;
        }
        if (!matched) throw new ApiException(401, "用户名或密码不正确");
        return user;
    }

    public synchronized String createSession(User user) {
        byte[] tokenBytes = new byte[32];
        random.nextBytes(tokenBytes);
        String token = hex(tokenBytes);
        sessions.put(token, Long.valueOf(user.id));
        try {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("token", token);
            row.put("userId", Long.valueOf(user.id));
            row.put("createdAt", now());
            appendLine(sessionsFile, Json.stringify(row));
        } catch (IOException ignored) {
        }
        return token;
    }

    public synchronized User userForToken(String token) {
        if (token == null) return null;
        Long userId = sessions.get(token);
        return userId == null ? null : usersById.get(userId);
    }

    public synchronized void destroySession(String token) {
        if (token != null) sessions.remove(token);
    }

    /** 会话当前长期有效；保留该入口便于以后加入过期清理。 */
    public synchronized void destroyExpiredSessions() {
        // 不做处理：两人私用场景下登录状态保持有效更方便。
    }

    /* ----------------------------- 联系人 ----------------------------- */

    private void addContactInternal(long userId, long contactId) {
        if (userId == contactId) return;
        String key = userId + ":" + contactId;
        if (!contactKeys.add(key)) return;
        contactRows.add(new String[]{String.valueOf(userId), String.valueOf(contactId)});
        try {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("userId", Long.valueOf(userId));
            row.put("contactId", Long.valueOf(contactId));
            row.put("createdAt", now());
            appendLine(contactsFile, Json.stringify(row));
        } catch (IOException ignored) {
        }
    }

    public synchronized void addContact(long userId, long contactId) throws ApiException {
        if (contactId == userId) throw new ApiException(400, "不能添加自己为联系人");
        if (!usersById.containsKey(contactId)) throw new ApiException(404, "用户不存在");
        addContactInternal(userId, contactId);
    }

    public synchronized List<Map<String, Object>> contacts(long userId) {
        List<Map<String, Object>> result = new ArrayList<>();
        for (String[] row : contactRows) {
            if (Long.parseLong(row[0]) != userId) continue;
            User user = usersById.get(Long.parseLong(row[1]));
            if (user != null) result.add(publicUser(user));
        }
        Collections.sort(result, new Comparator<Map<String, Object>>() {
            public int compare(Map<String, Object> left, Map<String, Object> right) {
                return String.valueOf(left.get("nickname")).compareTo(String.valueOf(right.get("nickname")));
            }
        });
        return result;
    }

    public synchronized List<Map<String, Object>> searchUsers(String query, long excludeId) {
        String needle = query == null ? "" : query.trim().toLowerCase(Locale.ROOT);
        List<Map<String, Object>> result = new ArrayList<>();
        if (needle.isEmpty()) return result;
        List<User> matched = new ArrayList<>();
        for (User user : users) {
            if (user.id == excludeId) continue;
            if (user.username.contains(needle) || user.nickname.toLowerCase(Locale.ROOT).contains(needle)) {
                matched.add(user);
            }
        }
        Collections.sort(matched, new Comparator<User>() {
            public int compare(User left, User right) {
                if (left.username.equals(needle) != right.username.equals(needle)) {
                    return left.username.equals(needle) ? -1 : 1;
                }
                return left.nickname.compareTo(right.nickname);
            }
        });
        Set<Long> contactIds = new HashSet<>();
        for (String[] row : contactRows) {
            if (Long.parseLong(row[0]) == excludeId) contactIds.add(Long.parseLong(row[1]));
        }
        for (User user : matched) {
            if (result.size() >= 20) break;
            Map<String, Object> item = publicUser(user);
            item.put("isContact", Boolean.valueOf(contactIds.contains(Long.valueOf(user.id))));
            result.add(item);
        }
        return result;
    }

    /* ----------------------------- 消息 ----------------------------- */

    public synchronized Message saveMessage(long senderId, long recipientId, String text, String clientId)
            throws ApiException {
        String content = text == null ? "" : text.trim();
        if (recipientId == senderId) throw new ApiException(400, "不能给自己发送消息");
        if (!usersById.containsKey(recipientId)) throw new ApiException(404, "接收人不存在");
        if (content.isEmpty() || content.codePointCount(0, content.length()) > MAX_MESSAGE_LENGTH) {
            throw new ApiException(400, "消息需为 1–2000 个字符");
        }
        if (clientId != null && !clientId.isEmpty()) {
            for (int i = messages.size() - 1; i >= 0; i--) {
                Message existing = messages.get(i);
                if (existing.senderId == senderId && clientId.equals(existing.clientId)) return existing;
            }
        }
        Message message = new Message();
        message.id = nextMessageId++;
        message.senderId = senderId;
        message.recipientId = recipientId;
        message.text = content;
        message.clientId = clientId != null && !clientId.isEmpty() ? clientId : null;
        message.createdAt = now();
        messages.add(message);
        try {
            appendLine(messagesFile, Json.stringify(messageJson(message)));
        } catch (IOException error) {
            throw new ApiException(500, "消息保存失败");
        }
        return message;
    }

    public synchronized Map<String, Object> publicMessage(Message message) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("id", Long.valueOf(message.id));
        map.put("senderId", Long.valueOf(message.senderId));
        map.put("recipientId", Long.valueOf(message.recipientId));
        map.put("text", message.text);
        if (message.clientId != null) map.put("clientId", message.clientId);
        map.put("createdAt", message.createdAt);
        if (message.readAt != null) map.put("readAt", message.readAt);
        return map;
    }

    public synchronized List<Message> conversation(long userId, long peerId, int limit) {
        List<Message> result = new ArrayList<>();
        for (int i = messages.size() - 1; i >= 0 && result.size() < limit; i--) {
            Message message = messages.get(i);
            boolean match = (message.senderId == userId && message.recipientId == peerId)
                    || (message.senderId == peerId && message.recipientId == userId);
            if (match) result.add(message);
        }
        Collections.reverse(result);
        return result;
    }

    public synchronized String markRead(long readerId, long peerId) {
        String timestamp = now();
        boolean changed = false;
        for (Message message : messages) {
            if (message.recipientId == readerId && message.senderId == peerId && message.readAt == null) {
                message.readAt = timestamp;
                changed = true;
            }
        }
        if (changed) rewriteAll();
        return timestamp;
    }

    public synchronized List<Map<String, Object>> conversations(long userId) {
        List<Map<String, Object>> result = new ArrayList<>();
        Map<Long, Message> lastByPeer = new LinkedHashMap<>();
        Map<Long, Integer> unread = new HashMap<>();
        for (int i = messages.size() - 1; i >= 0; i--) {
            Message message = messages.get(i);
            long peerId = -1;
            if (message.senderId == userId) peerId = message.recipientId;
            else if (message.recipientId == userId) peerId = message.senderId;
            if (peerId < 0) continue;
            if (!lastByPeer.containsKey(Long.valueOf(peerId))) lastByPeer.put(Long.valueOf(peerId), message);
            if (message.recipientId == userId && message.readAt == null) {
                Integer count = unread.get(Long.valueOf(peerId));
                unread.put(Long.valueOf(peerId), Integer.valueOf(count == null ? 1 : count.intValue() + 1));
            }
        }
        for (Map.Entry<Long, Message> entry : lastByPeer.entrySet()) {
            User peer = usersById.get(entry.getKey());
            if (peer == null) continue;
            Message last = entry.getValue();
            Map<String, Object> item = new LinkedHashMap<>();
            item.put("peer", publicUser(peer));
            Map<String, Object> lastMessage = new LinkedHashMap<>();
            lastMessage.put("text", last.text);
            lastMessage.put("createdAt", last.createdAt);
            lastMessage.put("senderId", Long.valueOf(last.senderId));
            item.put("lastMessage", lastMessage);
            Integer count = unread.get(entry.getKey());
            item.put("unread", Integer.valueOf(count == null ? 0 : count.intValue()));
            result.add(item);
        }
        return result;
    }

    /* ----------------------------- 工具 ----------------------------- */

    private static String hashPassword(String password, byte[] salt) throws Exception {
        PBEKeySpec spec = new PBEKeySpec(password.toCharArray(), salt, PBKDF2_ITERATIONS, 256);
        SecretKeyFactory factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1");
        byte[] key = factory.generateSecret(spec).getEncoded();
        spec.clearPassword();
        return hex(key);
    }

    private static boolean constantTimeEquals(String left, String right) {
        if (left == null || right == null) return false;
        byte[] a = left.getBytes();
        byte[] b = right.getBytes();
        return MessageDigest.isEqual(a, b);
    }

    private static String hex(byte[] data) {
        StringBuilder builder = new StringBuilder(data.length * 2);
        for (byte value : data) {
            builder.append(Character.forDigit((value >> 4) & 0xF, 16));
            builder.append(Character.forDigit(value & 0xF, 16));
        }
        return builder.toString();
    }

    private static byte[] unhex(String text) {
        if (text == null) return new byte[0];
        int length = text.length() / 2;
        byte[] data = new byte[length];
        for (int i = 0; i < length; i++) {
            data[i] = (byte) Integer.parseInt(text.substring(i * 2, i * 2 + 2), 16);
        }
        return data;
    }

    private static long longValue(Object value) {
        if (value instanceof Number) return ((Number) value).longValue();
        if (value instanceof String) {
            try {
                return Long.parseLong((String) value);
            } catch (NumberFormatException ignored) {
                return 0;
            }
        }
        return 0;
    }

    private static String stringValue(Object value) {
        return value == null ? null : String.valueOf(value);
    }
}
