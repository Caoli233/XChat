package com.xingxing.chat.server;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.UnsupportedEncodingException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * XChat 内置服务器：在手机本地提供网页界面、注册登录、联系人与实时消息。
 * 全部基于 java.* 实现，既能运行在 Android，也能在电脑上直接跑起来做测试。
 */
public final class ChatServer {

    public interface AssetSource {
        byte[] read(String path) throws IOException;
    }

    private static final String VERSION = "2.0.0";
    public static final int DEFAULT_PORT = 8787;
    private static final int MAX_BODY = 256 * 1024;

    private final Store store;
    private final AssetSource assets;
    private final String inviteCode;
    private final int maxUsers;
    private final boolean autoFriend;
    private final List<SseClient> clients = new ArrayList<>();
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket serverSocket;
    private Thread acceptThread;
    private volatile boolean running;

    public ChatServer(java.io.File dataDir, AssetSource assets, int preferredPort,
                      String inviteCode, int maxUsers, boolean autoFriend) throws IOException {
        this.store = new Store(dataDir);
        this.assets = assets;
        this.inviteCode = inviteCode == null ? "" : inviteCode;
        this.maxUsers = maxUsers;
        this.autoFriend = autoFriend;
        IOException lastError = null;
        for (int port = preferredPort; port < preferredPort + 12; port++) {
            try {
                ServerSocket socket = new ServerSocket();
                socket.setReuseAddress(true);
                socket.bind(new InetSocketAddress("0.0.0.0", port), 50);
                this.serverSocket = socket;
                lastError = null;
                break;
            } catch (IOException error) {
                lastError = error;
            }
        }
        if (serverSocket == null) throw lastError == null ? new IOException("无法监听端口") : lastError;
        store.destroyExpiredSessions();
    }

    public int getPort() {
        return serverSocket.getLocalPort();
    }

    public void start() {
        running = true;
        acceptThread = new Thread(new Runnable() {
            public void run() {
                acceptLoop();
            }
        }, "xingxing-accept");
        acceptThread.setDaemon(true);
        acceptThread.start();
    }

    public void stop() {
        running = false;
        try {
            if (serverSocket != null) serverSocket.close();
        } catch (IOException ignored) {
        }
        synchronized (clients) {
            for (SseClient client : new ArrayList<>(clients)) client.close();
            clients.clear();
        }
        pool.shutdownNow();
    }

    private void acceptLoop() {
        while (running) {
            try {
                final Socket socket = serverSocket.accept();
                pool.execute(new Runnable() {
                    public void run() {
                        handle(socket);
                    }
                });
            } catch (IOException error) {
                if (running) {
                    try {
                        Thread.sleep(50);
                    } catch (InterruptedException ignored) {
                        return;
                    }
                }
            }
        }
    }

    /* ----------------------------- HTTP ----------------------------- */

    private void handle(Socket socket) {
        boolean keepAlive = false;
        try {
            socket.setSoTimeout(30000);
            socket.setTcpNoDelay(true);
            InputStream input = socket.getInputStream();
            OutputStream output = socket.getOutputStream();

            String requestLine = readLine(input);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0].toUpperCase(Locale.ROOT);
            String target = parts[1];

            int contentLength = 0;
            String authorization = null;
            String line;
            while ((line = readLine(input)) != null && !line.isEmpty()) {
                int index = line.indexOf(':');
                if (index <= 0) continue;
                String key = line.substring(0, index).trim().toLowerCase(Locale.ROOT);
                String value = line.substring(index + 1).trim();
                if (key.equals("content-length")) {
                    try {
                        contentLength = Integer.parseInt(value);
                    } catch (NumberFormatException ignored) {
                        contentLength = 0;
                    }
                } else if (key.equals("authorization")) {
                    authorization = value;
                }
            }
            if (contentLength > MAX_BODY) {
                sendJson(output, 413, error("请求内容过大"));
                return;
            }
            byte[] body = readBody(input, contentLength);

            int queryIndex = target.indexOf('?');
            String path = queryIndex >= 0 ? target.substring(0, queryIndex) : target;
            Map<String, String> query = queryIndex >= 0 ? parseQuery(target.substring(queryIndex + 1)) : new LinkedHashMap<String, String>();
            path = URLDecoder.decode(path, "UTF-8");

            if (method.equals("OPTIONS")) {
                writeHead(output, 204, "text/plain", 0);
                output.flush();
                return;
            }

            if (path.equals("/api/events")) {
                keepAlive = true;
                handleEvents(socket, output, query.get("token"), authorization);
                return;
            }
            if (path.startsWith("/api/")) {
                handleApi(method, path, query, authorization, body, output);
                return;
            }
            serveAsset(path, output);
        } catch (Exception error) {
            // 单个请求失败不影响服务器继续运行
        } finally {
            if (!keepAlive) closeQuietly(socket);
        }
    }

    private void handleApi(String method, String path, Map<String, String> query,
                           String authorization, byte[] body, OutputStream output) throws IOException {
        try {
            if (method.equals("GET") && path.equals("/api/health")) {
                sendJson(output, 200, health());
                return;
            }
            if (method.equals("GET") && path.equals("/api/server-info")) {
                Map<String, Object> info = new LinkedHashMap<>();
                info.put("mode", "embedded");
                info.put("port", Integer.valueOf(getPort()));
                info.put("lanUrl", lanUrl());
                sendJson(output, 200, info);
                return;
            }
            Store.User user = requireUser(authorization);

            if (method.equals("POST") && path.equals("/api/auth/register")) {
                Map<String, Object> payload = Json.parseObject(new String(body, "UTF-8"));
                Store.User created = store.register(
                        str(payload.get("username")), str(payload.get("nickname")), str(payload.get("password")),
                        str(payload.get("inviteCode")), inviteCode, maxUsers, autoFriend);
                Map<String, Object> result = new LinkedHashMap<>();
                result.put("token", store.createSession(created));
                result.put("user", store.publicUser(created));
                sendJson(output, 201, result);
                return;
            }
            if (method.equals("POST") && path.equals("/api/auth/login")) {
                Map<String, Object> payload = Json.parseObject(new String(body, "UTF-8"));
                Store.User found = store.login(str(payload.get("username")), str(payload.get("password")));
                Map<String, Object> result = new LinkedHashMap<>();
                result.put("token", store.createSession(found));
                result.put("user", store.publicUser(found));
                sendJson(output, 200, result);
                return;
            }
            if (user == null) {
                sendJson(output, 401, error("请先登录"));
                return;
            }
            if (method.equals("GET") && path.equals("/api/me")) {
                sendJson(output, 200, single("user", store.publicUser(user)));
                return;
            }
            if (method.equals("POST") && path.equals("/api/auth/logout")) {
                store.destroySession(tokenOf(authorization));
                sendJson(output, 200, single("ok", Boolean.TRUE));
                return;
            }
            if (method.equals("GET") && path.equals("/api/users/search")) {
                String keyword = query.get("q");
                if (keyword == null || keyword.trim().isEmpty() || keyword.length() > 30) {
                    sendJson(output, 400, error("请输入要搜索的用户名或昵称"));
                    return;
                }
                List<Map<String, Object>> users = store.searchUsers(keyword, user.id);
                for (Map<String, Object> item : users) {
                    item.put("online", Boolean.valueOf(isOnline(((Number) item.get("id")).longValue())));
                }
                sendJson(output, 200, single("users", users));
                return;
            }
            if (method.equals("GET") && path.equals("/api/contacts")) {
                sendJson(output, 200, single("contacts", store.contacts(user.id)));
                return;
            }
            if (method.equals("POST") && path.equals("/api/contacts")) {
                Map<String, Object> payload = Json.parseObject(new String(body, "UTF-8"));
                long contactId = longOf(payload.get("userId"));
                store.addContact(user.id, contactId);
                sendJson(output, 201, single("contact", store.publicUser(store.findUser(contactId))));
                return;
            }
            if (method.equals("GET") && path.equals("/api/conversations")) {
                sendJson(output, 200, single("conversations", store.conversations(user.id)));
                return;
            }
            if (method.equals("POST") && path.equals("/api/messages")) {
                Map<String, Object> payload = Json.parseObject(new String(body, "UTF-8"));
                handleSend(user, payload, output);
                return;
            }
            if (path.startsWith("/api/messages/")) {
                String rest = path.substring("/api/messages/".length());
                if (rest.endsWith("/read") && method.equals("POST")) {
                    long peerId = Long.parseLong(rest.substring(0, rest.length() - "/read".length()));
                    String readAt = store.markRead(user.id, peerId);
                    Map<String, Object> payload = new LinkedHashMap<>();
                    payload.put("readerId", Long.valueOf(user.id));
                    payload.put("peerId", Long.valueOf(peerId));
                    payload.put("readAt", readAt);
                    broadcast(user.id, "messages:read", payload);
                    broadcast(peerId, "messages:read", payload);
                    sendJson(output, 200, single("ok", Boolean.TRUE));
                    return;
                }
                if (method.equals("GET")) {
                    long peerId = Long.parseLong(rest);
                    Store.User peer = store.findUser(peerId);
                    if (peer == null) {
                        sendJson(output, 404, error("聊天对象不存在"));
                        return;
                    }
                    int limit = parseInt(query.get("limit"), 100);
                    limit = Math.max(1, Math.min(limit, 200));
                    List<Map<String, Object>> list = new ArrayList<>();
                    for (Store.Message message : store.conversation(user.id, peerId, limit)) {
                        list.add(store.publicMessage(message));
                    }
                    Map<String, Object> result = new LinkedHashMap<>();
                    result.put("peer", store.publicUser(peer));
                    result.put("messages", list);
                    sendJson(output, 200, result);
                    return;
                }
            }
            if (method.equals("POST") && path.equals("/api/typing")) {
                Map<String, Object> payload = Json.parseObject(new String(body, "UTF-8"));
                long peerId = longOf(payload.get("toUserId"));
                if (peerId > 0) {
                    Map<String, Object> event = new LinkedHashMap<>();
                    event.put("senderId", Long.valueOf(user.id));
                    event.put("isTyping", Boolean.valueOf(boolOf(payload.get("isTyping"))));
                    broadcast(peerId, "typing", event);
                }
                sendJson(output, 200, single("ok", Boolean.TRUE));
                return;
            }
            sendJson(output, 404, error("接口不存在"));
        } catch (Store.ApiException error) {
            sendJson(output, error.status, error(error.getMessage()));
        } catch (NumberFormatException error) {
            sendJson(output, 400, error("参数格式不正确"));
        } catch (UnsupportedEncodingException error) {
            sendJson(output, 400, error("请求编码不正确"));
        }
    }

    private void handleSend(Store.User user, Map<String, Object> payload, OutputStream output) throws IOException {
        try {
            Store.Message saved = store.saveMessage(
                    user.id, longOf(payload.get("toUserId")),
                    str(payload.get("text")), str(payload.get("clientId")));
            Map<String, Object> message = store.publicMessage(saved);
            broadcast(user.id, "message:new", message);
            broadcast(saved.recipientId, "message:new", message);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("ok", Boolean.TRUE);
            result.put("message", message);
            sendJson(output, 200, result);
        } catch (Store.ApiException error) {
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("ok", Boolean.FALSE);
            result.put("error", error.getMessage());
            sendJson(output, error.status, result);
        }
    }

    /* ----------------------------- 实时事件 ----------------------------- */

    private void handleEvents(Socket socket, OutputStream output, String queryToken, String authorization)
            throws IOException {
        String token = queryToken != null ? queryToken : tokenOf(authorization);
        Store.User user = store.userForToken(token);
        if (user == null) {
            sendJson(output, 401, error("登录已失效，请重新登录"));
            closeQuietly(socket);
            return;
        }
        String header = "HTTP/1.1 200 OK\r\n"
                + "Content-Type: text/event-stream; charset=utf-8\r\n"
                + "Cache-Control: no-cache, no-transform\r\n"
                + "Connection: keep-alive\r\n"
                + "X-Accel-Buffering: no\r\n"
                + "Access-Control-Allow-Origin: *\r\n\r\n";
        output.write(header.getBytes("UTF-8"));
        output.flush();

        SseClient client = new SseClient(user.id, output);
        synchronized (clients) {
            clients.add(client);
        }
        Map<String, Object> presence = new LinkedHashMap<>();
        List<Long> online = new ArrayList<>();
        synchronized (clients) {
            for (SseClient other : clients) {
                if (!online.contains(Long.valueOf(other.userId))) online.add(Long.valueOf(other.userId));
            }
        }
        presence.put("userIds", online);
        client.send("presence:list", presence);
        broadcastExcept(user.id, "presence:update", presenceUpdate(user.id, true));

        try {
            while (running && !socket.isClosed()) {
                String event = client.queue.poll(15, TimeUnit.SECONDS);
                if (event == null) {
                    output.write(": ping\n\n".getBytes("UTF-8"));
                    output.flush();
                } else {
                    output.write(event.getBytes("UTF-8"));
                    output.flush();
                }
            }
        } catch (Exception ignored) {
        } finally {
            synchronized (clients) {
                clients.remove(client);
            }
            if (!isOnline(user.id)) {
                broadcastExcept(user.id, "presence:update", presenceUpdate(user.id, false));
            }
            closeQuietly(socket);
        }
    }

    private Map<String, Object> presenceUpdate(long userId, boolean online) {
        Map<String, Object> event = new LinkedHashMap<>();
        event.put("userId", Long.valueOf(userId));
        event.put("online", Boolean.valueOf(online));
        return event;
    }

    private boolean isOnline(long userId) {
        synchronized (clients) {
            for (SseClient client : clients) {
                if (client.userId == userId) return true;
            }
        }
        return false;
    }

    private void broadcast(long userId, String event, Object data) {
        String payload = "event: " + event + "\ndata: " + Json.stringify(data) + "\n\n";
        synchronized (clients) {
            for (SseClient client : clients) {
                if (client.userId == userId) client.offer(payload);
            }
        }
    }

    private void broadcastExcept(long userId, String event, Object data) {
        String payload = "event: " + event + "\ndata: " + Json.stringify(data) + "\n\n";
        synchronized (clients) {
            for (SseClient client : clients) {
                if (client.userId != userId) client.offer(payload);
            }
        }
    }

    private static final class SseClient {
        final long userId;
        final OutputStream output;
        final ArrayBlockingQueue<String> queue = new ArrayBlockingQueue<>(256);
        private boolean closed;

        SseClient(long userId, OutputStream output) {
            this.userId = userId;
            this.output = output;
        }

        void send(String event, Object data) {
            offer("event: " + event + "\ndata: " + Json.stringify(data) + "\n\n");
        }

        void offer(String payload) {
            if (!closed) queue.offer(payload);
        }

        void close() {
            closed = true;
            try {
                output.close();
            } catch (IOException ignored) {
            }
        }
    }

    /* ----------------------------- 静态资源 ----------------------------- */

    private void serveAsset(String path, OutputStream output) throws IOException {
        String file = path.equals("/") || path.isEmpty() ? "index.html" : path.substring(1);
        if (file.contains("..")) {
            sendJson(output, 400, error("路径不正确"));
            return;
        }
        byte[] data;
        try {
            data = assets.read(file);
        } catch (IOException error) {
            data = null;
        }
        if (data == null) {
            if (!file.contains(".")) {
                byte[] index = assets.read("index.html");
                writeHead(output, 200, "text/html; charset=utf-8", index.length);
                output.write(index);
                output.flush();
                return;
            }
            sendJson(output, 404, error("页面不存在"));
            return;
        }
        writeHead(output, 200, contentType(file), data.length);
        output.write(data);
        output.flush();
    }

    private static String contentType(String file) {
        String lower = file.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html; charset=utf-8";
        if (lower.endsWith(".js")) return "application/javascript; charset=utf-8";
        if (lower.endsWith(".css")) return "text/css; charset=utf-8";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".json")) return "application/json; charset=utf-8";
        if (lower.endsWith(".png")) return "image/png";
        return "application/octet-stream";
    }

    /* ----------------------------- 响应与工具 ----------------------------- */

    private Map<String, Object> health() {
        int count = store.userCount();
        Map<String, Object> registration = new LinkedHashMap<>();
        registration.put("inviteRequired", Boolean.valueOf(!inviteCode.isEmpty()));
        registration.put("open", Boolean.valueOf(maxUsers <= 0 || count < maxUsers));
        registration.put("seatsLeft", maxUsers > 0 ? Integer.valueOf(Math.max(maxUsers - count, 0)) : null);
        registration.put("maxUsers", maxUsers > 0 ? Integer.valueOf(maxUsers) : null);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("ok", Boolean.TRUE);
        result.put("name", "XChat");
        result.put("version", VERSION);
        result.put("mode", "embedded");
        result.put("transport", "sse");
        result.put("registration", registration);
        result.put("lanUrl", lanUrl());
        return result;
    }

    public String lanUrl() {
        return "http://" + lanAddress() + ":" + getPort();
    }

    public static String lanAddress() {
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (!network.isUp() || network.isLoopback()) continue;
                Enumeration<InetAddress> addresses = network.getInetAddresses();
                while (addresses.hasMoreElements()) {
                    InetAddress address = addresses.nextElement();
                    if (address instanceof Inet4Address && address.isSiteLocalAddress()) {
                        return address.getHostAddress();
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return "127.0.0.1";
    }

    private Store.User requireUser(String authorization) {
        return store.userForToken(tokenOf(authorization));
    }

    private static String tokenOf(String authorization) {
        if (authorization == null) return null;
        String value = authorization.trim();
        if (value.regionMatches(true, 0, "Bearer ", 0, 7)) return value.substring(7).trim();
        return value;
    }

    private static Map<String, Object> single(String key, Object value) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put(key, value);
        return map;
    }

    private static Map<String, Object> error(String message) {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("error", message);
        return map;
    }

    private static void sendJson(OutputStream output, int status, Map<String, Object> payload) throws IOException {
        byte[] data = Json.stringify(payload).getBytes("UTF-8");
        writeHead(output, status, "application/json; charset=utf-8", data.length);
        output.write(data);
        output.flush();
    }

    private static void writeHead(OutputStream output, int status, String type, int length) throws IOException {
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(status).append(' ').append(statusText(status)).append("\r\n");
        head.append("Content-Type: ").append(type).append("\r\n");
        head.append("Content-Length: ").append(length).append("\r\n");
        head.append("Cache-Control: no-store\r\n");
        head.append("Access-Control-Allow-Origin: *\r\n");
        head.append("Access-Control-Allow-Headers: content-type, authorization\r\n");
        head.append("Connection: close\r\n\r\n");
        output.write(head.toString().getBytes("UTF-8"));
    }

    private static String statusText(int status) {
        switch (status) {
            case 200: return "OK";
            case 201: return "Created";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 409: return "Conflict";
            case 413: return "Payload Too Large";
            default: return "Internal Server Error";
        }
    }

    private static String readLine(InputStream input) throws IOException {
        StringBuilder builder = new StringBuilder();
        int value;
        boolean any = false;
        while ((value = input.read()) != -1) {
            any = true;
            if (value == '\n') break;
            if (value != '\r') builder.append((char) value);
        }
        if (!any && builder.length() == 0) return null;
        return builder.toString();
    }

    private static byte[] readBody(InputStream input, int length) throws IOException {
        byte[] data = new byte[Math.max(length, 0)];
        int read = 0;
        while (read < length) {
            int count = input.read(data, read, length - read);
            if (count < 0) break;
            read += count;
        }
        if (read == length) return data;
        byte[] shorter = new byte[read];
        System.arraycopy(data, 0, shorter, 0, read);
        return shorter;
    }

    private static Map<String, String> parseQuery(String raw) throws UnsupportedEncodingException {
        Map<String, String> query = new LinkedHashMap<>();
        if (raw == null || raw.isEmpty()) return query;
        for (String pair : raw.split("&")) {
            int index = pair.indexOf('=');
            if (index < 0) {
                query.put(URLDecoder.decode(pair, "UTF-8"), "");
            } else {
                query.put(URLDecoder.decode(pair.substring(0, index), "UTF-8"),
                        URLDecoder.decode(pair.substring(index + 1), "UTF-8"));
            }
        }
        return query;
    }

    private static void closeQuietly(Socket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
        }
    }

    private static long longOf(Object value) {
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

    private static boolean boolOf(Object value) {
        if (value instanceof Boolean) return ((Boolean) value).booleanValue();
        return value != null && Boolean.parseBoolean(String.valueOf(value));
    }

    private static String str(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    private static int parseInt(String value, int fallback) {
        if (value == null) return fallback;
        try {
            return Integer.parseInt(value.trim());
        } catch (NumberFormatException ignored) {
            return fallback;
        }
    }

    public static List<String> assetList() {
        return Collections.emptyList();
    }
}
