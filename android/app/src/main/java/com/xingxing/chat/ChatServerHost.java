package com.xingxing.chat;

import android.content.Context;

import com.xingxing.chat.server.ChatServer;
import com.xingxing.chat.server.Json;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.security.SecureRandom;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 全局持有 App 内置的聊天服务器。
 *
 * <p>整个 App 只有这一个服务器实例：Activity 负责显示界面，Service 负责让它在后台继续活着。
 * 服务器直接读取打包进 App 的网页资源，数据存在 App 私有目录里，因此用户不需要安装任何
 * 额外软件、不需要电脑、不需要登录任何云服务。</p>
 */
public final class ChatServerHost {
    /** 0 = 不限制注册人数（内置服务器同样适用）。 */
    public static final int MAX_USERS = 0;
    private static final String PREF_NAME = "xingxing";
    private static final String PREF_INVITE = "invite_code";

    private static ChatServer server;
    private static int port;
    private static String inviteCode = "";
    private static String lanUrl = "";
    private static String lastError = "";

    private ChatServerHost() {
    }

    public static synchronized boolean start(Context context) {
        if (server != null) return true;
        Context app = context.getApplicationContext();
        try {
            inviteCode = ensureInviteCode(app);
            File dataDir = new File(app.getFilesDir(), "chat-data");
            if (!dataDir.isDirectory() && !dataDir.mkdirs()) {
                throw new IOException("无法创建数据目录");
            }
            ChatServer instance = new ChatServer(
                    dataDir,
                    new AppAssets(app),
                    ChatServer.DEFAULT_PORT,
                    inviteCode,
                    MAX_USERS,
                    true);
            instance.start();
            server = instance;
            port = instance.getPort();
            lanUrl = instance.lanUrl();
            lastError = "";
            return true;
        } catch (Exception error) {
            lastError = error.getClass().getSimpleName() + (error.getMessage() == null ? "" : ": " + error.getMessage());
            server = null;
            port = 0;
            lanUrl = "";
            return false;
        }
    }

    public static synchronized void stop() {
        if (server != null) {
            try {
                server.stop();
            } catch (Exception ignored) {
            }
            server = null;
            port = 0;
            lanUrl = "";
        }
    }

    public static synchronized boolean isRunning() {
        return server != null;
    }

    public static synchronized int getPort() {
        return port;
    }

    public static synchronized String getLanUrl() {
        return lanUrl;
    }

    public static synchronized String getInviteCode() {
        return inviteCode;
    }

    public static synchronized String getLastError() {
        return lastError;
    }

    /** 注入给网页的服务器信息，避免用户手填地址。 */
    public static synchronized String infoJson() {
        Map<String, Object> info = new LinkedHashMap<>();
        info.put("mode", "embedded");
        info.put("running", Boolean.valueOf(server != null));
        info.put("port", Integer.valueOf(port));
        info.put("lanUrl", lanUrl);
        info.put("inviteCode", inviteCode);
        info.put("maxUsers", MAX_USERS > 0 ? Integer.valueOf(MAX_USERS) : null);
        info.put("error", lastError);
        return Json.stringify(info);
    }

    private static String ensureInviteCode(Context context) {
        String saved = context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
                .getString(PREF_INVITE, "");
        if (saved != null && saved.length() >= 4) return saved;
        String created = randomCode();
        context.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
                .edit().putString(PREF_INVITE, created).apply();
        return created;
    }

    private static String randomCode() {
        SecureRandom random = new SecureRandom();
        StringBuilder builder = new StringBuilder(6);
        for (int index = 0; index < 6; index++) {
            builder.append((char) ('0' + random.nextInt(10)));
        }
        return builder.toString();
    }

    /** 从 APK 的 assets 里读取网页文件。 */
    private static final class AppAssets implements ChatServer.AssetSource {
        private final Context context;

        AppAssets(Context context) {
            this.context = context;
        }

        @Override
        public byte[] read(String path) throws IOException {
            InputStream input = context.getAssets().open(path);
            try {
                byte[] data = new byte[input.available() > 0 ? input.available() : 8192];
                int read = 0;
                while (true) {
                    if (read == data.length) {
                        byte[] bigger = new byte[data.length * 2];
                        System.arraycopy(data, 0, bigger, 0, read);
                        data = bigger;
                    }
                    int count = input.read(data, read, data.length - read);
                    if (count < 0) break;
                    read += count;
                }
                if (read == data.length) return data;
                byte[] exact = new byte[read];
                System.arraycopy(data, 0, exact, 0, read);
                return exact;
            } finally {
                input.close();
            }
        }
    }
}
