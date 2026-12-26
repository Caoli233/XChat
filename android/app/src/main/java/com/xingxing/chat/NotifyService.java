package com.xingxing.chat;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * 后台提醒服务：用登录令牌定时问服务器有没有新消息 / 来电，有就发系统横幅通知。
 * 为了让“随时都能弹窗”，退到后台时会临时升为前台服务（只挂一条极简的静默提示），
 * 回到 App 前台就撤掉，所以平时看 App 时通知栏是干净的。
 * 服务万一被系统清理，PollJobService（15 分钟一次）和开机自启会把它拉回来。
 */
public class NotifyService extends Service {
    public static final String CHANNEL_MESSAGE = "xingxing-message";
    public static final String CHANNEL_CALL = "xingxing-call";
    public static final String CHANNEL_SERVICE = "xingxing-connection";

    public static final int ID_MESSAGE = 1201;
    public static final int ID_CALL = 1301;
    public static final int ID_SERVICE = 1101;

    /** 退到后台时把服务提成前台，保证和服务器一直连着；回到 App 前台再撤掉。 */
    static final String PREFS = "xingxing";
    static final String PREF_TOKEN = "notify_token";
    static final String PREF_USER = "notify_user";
    static final String PREF_BASE = "notify_base";
    static final String PREF_AFTER = "notify_after";
    static final String PREF_SIGNAL = "notify_signal";
    static final String PREF_ALIGN = "notify_align";
    static final String PREF_RINGTONE = "notify_ringtone";
    static final String PREF_RINGTONE_NAME = "notify_ringtone_name";
    static final String PREF_TONE = "notify_tone";
    static final String PREF_TONE_NAME = "notify_tone_name";
    static final String PREF_HIDE = "pref_hide_content";
    static final String PREF_AVATAR = "pref_notify_avatar";
    static final String PREF_REPLY = "pref_notify_reply";
    static final String PREF_PENDING_CALL = "pending_call";

    /** 后台轮询间隔：2 分钟一次，一天约 720 次请求，额度扛得住，消息最多晚 2 分钟。 */
    static final long BACKGROUND_INTERVAL_MS = 120 * 1000L;
    /** 看护闹钟间隔，和轮询间隔对齐，避免重复请求浪费额度。 */
    static final long WATCHDOG_MS = 120 * 1000L;
    /** 两次请求至少间隔这么久，闹钟和循环同时醒也不会双倍扣额度。 */
    static final long MIN_POLL_GAP_MS = 45 * 1000L;

    private volatile boolean running = false;
    private Thread worker;
    private PowerManager.WakeLock wakeLock;
    private static MediaPlayer ringPlayer;
    private static long ringStartedAt = 0;

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels(getApplicationContext());
        acquireWakeLock();
    }

    private void acquireWakeLock() {
        try {
            PowerManager manager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (manager == null) return;
            wakeLock = manager.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xingxing:notify");
            wakeLock.setReferenceCounted(false);
            renewWakeLock();
        } catch (Exception ignored) {
        }
    }

    /** 每隔一会儿续一次，避免锁超时后系统把网络掐掉。 */
    private void renewWakeLock() {
        try {
            if (wakeLock != null && !wakeLock.isHeld()) wakeLock.acquire(10 * 60 * 1000L);
        } catch (Exception ignored) {
        }
    }

    public static void start(Context context) {
        try {
            context.startService(new Intent(context, NotifyService.class));
        } catch (Exception ignored) {
        }
    }

    /** 开机后由 BootReceiver 拉起。 */
    public static void startFromBoot(Context context) {
        start(context);
        scheduleWatchdog(context);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        stopForegroundCompat();
        if (!running) {
            running = true;
            worker = new Thread(this::loop, "xingxing-notify");
            worker.setDaemon(true);
            worker.start();
        }
        ensureJobScheduled(this);
        scheduleWatchdog(this);
        // 国产系统有时会把闹钟清掉，这里每次启动都重新授一遍，保证后台一直被唤醒
        try {
            android.app.AlarmManager am = (android.app.AlarmManager) getSystemService(Context.ALARM_SERVICE);
            if (am != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                // 没有精准闹钟权限时退而求其次，用不精准但能唤醒的方式
                scheduleWatchdog(this);
            }
        } catch (Exception ignored) {
        }
        return START_STICKY;
    }

    /**
     * 看护闹钟：不挂任何通知，靠闹钟每隔一分半把服务叫起来，
     * 万一被系统清理也能尽快恢复，来消息、来电照样能弹。
     */
    static void scheduleWatchdog(Context context) {
        try {
            android.app.AlarmManager manager = (android.app.AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (manager == null) return;
            Intent intent = new Intent(context, AlarmReceiver.class);
            PendingIntent pending = PendingIntent.getBroadcast(context, 77, intent, pendingFlags());
            long triggerAt = System.currentTimeMillis() + WATCHDOG_MS;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !manager.canScheduleExactAlarms()) {
                manager.setAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pending);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                manager.setExactAndAllowWhileIdle(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pending);
            } else {
                manager.setExact(android.app.AlarmManager.RTC_WAKEUP, triggerAt, pending);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        // 用户从最近任务里划掉 App 时，尽量让提醒服务继续活着
        scheduleWatchdog(this);
        super.onTaskRemoved(rootIntent);
    }

    private void stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Exception ignored) {
        }
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) manager.cancel(ID_SERVICE);
        } catch (Exception ignored) {
        }
    }

    static void ensureJobScheduled(Context context) {
        try {
            android.app.job.JobScheduler scheduler = (android.app.job.JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
            if (scheduler == null) return;
            boolean exists = false;
            for (android.app.job.JobInfo info : scheduler.getAllPendingJobs()) {
                if (info.getId() == PollJobService.JOB_ID) {
                    exists = true;
                    break;
                }
            }
            if (exists) return;
            android.app.job.JobInfo job = new android.app.job.JobInfo.Builder(
                    PollJobService.JOB_ID, new android.content.ComponentName(context, PollJobService.class))
                    .setPeriodic(15 * 60 * 1000L)
                    .setPersisted(true)
                    .setRequiredNetworkType(android.app.job.JobInfo.NETWORK_TYPE_ANY)
                    .build();
            scheduler.schedule(job);
        } catch (Exception ignored) {
        }
    }

    /** 当前应该使用的新消息渠道 ID：锁屏隐藏、自定义提示音都会换一个渠道，让系统立刻生效。 */
    static String messageChannelId(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        boolean hide = prefs.getBoolean(PREF_HIDE, false);
        String tone = prefs.getString(PREF_TONE, "");
        String toneKey = (tone == null || tone.isEmpty()) ? "d" : Integer.toHexString(tone.hashCode());
        return "xingxing-msg-" + (hide ? "h" : "v") + "-" + toneKey;
    }

    /** 不管服务在不在跑，都可以调用它来按最新偏好重建通知渠道。 */
    static void refreshChannels(Context context) {
        ensureChannels(context.getApplicationContext());
    }

    static void ensureChannels(Context ctx) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        // 旧的常驻通知渠道、旧版本消息渠道全部清掉，避免残留旧设置
        try {
            manager.deleteNotificationChannel("xingxing-loop");
            manager.deleteNotificationChannel(CHANNEL_SERVICE);
            manager.cancel(ID_SERVICE);
            String keep = messageChannelId(ctx);
            NotificationChannel old = manager.getNotificationChannel(CHANNEL_MESSAGE);
            if (old != null && !CHANNEL_MESSAGE.equals(keep)) manager.deleteNotificationChannel(CHANNEL_MESSAGE);
            for (NotificationChannel ch : manager.getNotificationChannels()) {
                String id = ch.getId();
                if (id != null && id.startsWith("xingxing-msg-") && !id.equals(keep)) manager.deleteNotificationChannel(id);
            }
        } catch (Exception ignored) {
        }

        boolean hide = prefs.getBoolean(PREF_HIDE, false);
        String tone = prefs.getString(PREF_TONE, "");
        String channelId = messageChannelId(ctx);
        NotificationChannel message = new NotificationChannel(channelId, "新消息通知", NotificationManager.IMPORTANCE_HIGH);
        message.setDescription("收到好友或群聊消息时在屏幕顶部弹出横幅");
        message.enableVibration(true);
        message.setVibrationPattern(new long[]{0, 200, 120, 200});
        message.setShowBadge(true);
        message.setLockscreenVisibility(hide ? Notification.VISIBILITY_SECRET : Notification.VISIBILITY_PRIVATE);
        if (tone != null && !tone.isEmpty()) {
            try {
                AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build();
                message.setSound(Uri.parse(tone), attrs);
            } catch (Exception ignored) {
            }
        }
        // 没设置自定义提示音时不调用 setSound，渠道会使用系统默认提示音
        manager.createNotificationChannel(message);

        // 来电铃声由 App 自己播放（用户可换自己的音频），所以渠道本身不设声音
        NotificationChannel call = new NotificationChannel(CHANNEL_CALL, "语音来电", NotificationManager.IMPORTANCE_HIGH);
        call.setDescription("收到语音通话时弹出来电界面并响铃");
        call.setSound(null, null);
        call.enableVibration(true);
        call.setVibrationPattern(new long[]{0, 900, 700, 900, 700, 900});
        call.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        manager.createNotificationChannel(call);
    }

    private void loop() {
        while (running) {
            renewWakeLock();
            // App 就在眼前时由网页自己收消息，原生不再额外请求，省服务器额度
            if (MainActivity.isForeground) {
                try {
                    Thread.sleep(15000);
                } catch (InterruptedException ignored) {
                    break;
                }
                continue;
            }
            try {
                pollOnce(NotifyService.this);
            } catch (Exception ignored) {
            }
            try {
                Thread.sleep(BACKGROUND_INTERVAL_MS);
            } catch (InterruptedException ignored) {
                break;
            }
        }
        // 线程意外退出时，安排下一次看护闹钟把服务拉回来
        scheduleWatchdog(this);
    }

    /** 返回 true 表示已经配置好账号并完成了一轮请求。闹钟看护也直接调这个。 */
    static boolean pollOnce(Context context) throws Exception {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String token = prefs.getString(PREF_TOKEN, "");
        if (token == null || token.isEmpty()) return false;
        String base = prefs.getString(PREF_BASE, "");
        if (base == null || base.isEmpty()) base = MainActivity.CLOUD_URL;
        base = base.replaceAll("/+$", "");

        long lastPoll = prefs.getLong("notify_last_poll", 0);
        if (System.currentTimeMillis() - lastPoll < MIN_POLL_GAP_MS) return true;
        prefs.edit().putLong("notify_last_poll", System.currentTimeMillis()).apply();

        long after = prefs.getLong(PREF_AFTER, 0);
        long signalAfter = prefs.getLong(PREF_SIGNAL, 0);
        boolean align = prefs.getBoolean(PREF_ALIGN, false) || (after == 0 && signalAfter == 0);
        String url = base + "/api/sync?afterId=" + after + "&signalAfter=" + signalAfter + (align ? "&init=1" : "");

        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(8000);
            conn.setReadTimeout(10000);
            conn.setRequestMethod("GET");
            conn.setRequestProperty("Authorization", "Bearer " + token);
            conn.setRequestProperty("Accept", "application/json");
            int code = conn.getResponseCode();
            if (code == 401) {
                prefs.edit().remove(PREF_TOKEN).apply();
                return false;
            }
            if (code != 200) return true;

            StringBuilder text = new StringBuilder();
            try (InputStream in = conn.getInputStream(); BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                String line;
                while ((line = reader.readLine()) != null) text.append(line);
            }
            JSONObject data = new JSONObject(text.toString());

            long newAfter = data.optLong("maxId", after);
            long newSignal = data.optLong("signalMax", signalAfter);

            boolean foreground = MainActivity.isForeground;
            String myId = prefs.getString(PREF_USER, "");
            if (!align && !foreground) {
                JSONArray messages = data.optJSONArray("messages");
                if (messages != null && messages.length() > 0) {
                    String lastTitle = "";
                    String lastText = "";
                    String lastSenderId = "";
                    String lastGroupId = "";
                    String lastAvatar = "";
                    int count = 0;
                    for (int i = 0; i < messages.length(); i++) {
                        JSONObject m = messages.optJSONObject(i);
                        if (m == null) continue;
                        if (m.optString("senderId", "").equals(myId)) continue;
                        if (m.optBoolean("recalled", false) || m.optBoolean("burned", false)) continue;
                        count++;
                        JSONObject senderObj = m.optJSONObject("sender");
                        String name = cleanName(senderObj != null ? senderObj.optString("nickname", "") : "");
                        if (senderObj != null) {
                            String remark = cleanName(senderObj.optString("remark", ""));
                            if (!remark.isEmpty()) name = remark;
                        }
                        if (name.isEmpty()) name = "新消息";
                        lastTitle = name;
                        lastText = previewOf(m);
                        lastSenderId = m.optString("senderId", "");
                        lastGroupId = m.optString("groupId", "");
                        lastAvatar = senderObj != null ? senderObj.optString("avatar", "") : "";
                    }
                    if (count > 0) showMessageNotification(context, lastTitle, lastText, count, lastSenderId, lastGroupId, lastAvatar);
                }

                JSONArray signals = data.optJSONArray("signals");
                if (signals != null) {
                    JSONObject offer = null;
                    for (int i = 0; i < signals.length(); i++) {
                        JSONObject sig = signals.optJSONObject(i);
                        if (sig != null && "offer".equals(sig.optString("kind", ""))) offer = sig;
                    }
                    if (offer != null) {
                        JSONObject from = offer.optJSONObject("from");
                        String name = cleanName(from != null ? from.optString("nickname", "") : "");
                        if (name.isEmpty()) name = "好友";
                        String payload = offer.optString("payload", "");
                        boolean video = false;
                        try {
                            if (payload.startsWith("{")) video = new JSONObject(payload).optBoolean("video", false);
                            else if (payload.contains("video") && payload.contains("true")) video = true;
                        } catch (Exception ignored) {
                        }
                        String avatar = from != null ? from.optString("avatar", "") : "";
                        try {
                            JSONObject pending = new JSONObject();
                            pending.put("fromUserId", offer.optLong("fromUserId", 0));
                            pending.put("fromName", name);
                            pending.put("fromAvatar", avatar);
                            pending.put("video", video);
                            pending.put("payload", payload);
                            pending.put("createdAt", System.currentTimeMillis());
                            prefs.edit().putString(PREF_PENDING_CALL, pending.toString()).apply();
                        } catch (Exception ignored) {
                        }
                        showCallNotification(context, name, video, avatar);
                        startRingtone(context);
                    }
                }
            }

            SharedPreferences.Editor editor = prefs.edit();
            if (newAfter > after) editor.putLong(PREF_AFTER, newAfter);
            if (newSignal > signalAfter) editor.putLong(PREF_SIGNAL, newSignal);
            if (align) editor.putBoolean(PREF_ALIGN, false);
            editor.apply();
            return true;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private static int pendingFlags() {
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        return flags;
    }


    /** 8F 密文：每个字都在 U+00A1 ~ U+01A1 的词语库里（跳过软连字符）。通知里不直接展示密文。 */
    static boolean looksLikeCipher(String text) {
        try {
            String cleaned = text.replaceAll("[\\s\\u200B-\\u200D\\uFEFF]+", "");
            if (cleaned.length() < 2) return false;
            for (int i = 0; i < cleaned.length(); i++) {
                char ch = cleaned.charAt(i);
                if (ch < 0x00A1 || ch > 0x01A1 || ch == 0x00AD) return false;
            }
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    /** 根据消息类型生成通知栏里显示的预览文字。 */
    static String previewOf(JSONObject m) {
        String kind = m.optString("kind", "text");
        if (m.optBoolean("locked", false)) return "⏳ 时光胶囊：到时间才会送达";
        if (m.optBoolean("e2ee", false)) return "🔒 加密消息";
        if ("voice".equals(kind)) return "🎤 语音消息";
        if ("sticker".equals(kind)) return "😀 表情贴纸";
        if ("pat".equals(kind)) return "👋 拍了拍你";
        if ("game_invite".equals(kind)) {
            String meta = m.optString("meta", "");
            return meta.contains("draw") ? "🎨 邀请你一起玩你画我猜" : "⚫ 邀请你一起玩五子棋";
        }
        if ("pet_invite".equals(kind)) return "🐾 邀请你一起养星星兽";
        if ("relation".equals(kind)) {
            String meta = m.optString("meta", "");
            if (meta.contains("brother")) return "🤝 向你发来兄弟邀请";
            if (meta.contains("bestie")) return "👭 向你发来闺蜜邀请";
            if (meta.contains("buddy")) return "🍻 向你发来基友邀请";
            if (meta.contains("sworn")) return "⚡ 向你发来死党邀请";
            return "💞 向你发来恋人邀请";
        }
        String text = m.optString("text", "");
        if (text != null && !text.isEmpty()) {
            if (looksLikeCipher(text)) return "🔐 密文消息";
            return text;
        }
        if (m.optString("image", "").length() > 0) return "[图片]";
        return "[新消息]";
    }

    /** 把网页传来的 data:image/...;base64 头像解成 Bitmap，用于横幅左边的大图标。 */
    static android.graphics.Bitmap decodeAvatar(String avatar) {
        try {
            if (avatar == null || !avatar.startsWith("data:image")) return null;
            int comma = avatar.indexOf(',');
            if (comma < 0) return null;
            byte[] bytes = android.util.Base64.decode(avatar.substring(comma + 1), android.util.Base64.DEFAULT);
            if (bytes.length > 400000) return null;
            return android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
        } catch (Exception error) {
            return null;
        }
    }

    /** 服务端可能返回 JSON null，optString 会拿到字符串 "null"，统一按空处理。 */
    static String cleanName(String value) {
        if (value == null) return "";
        String text = value.trim();
        if (text.isEmpty() || "null".equalsIgnoreCase(text) || "(null)".equalsIgnoreCase(text)) return "";
        return text;
    }

    static void showMessageNotification(Context context, String title, String body, int count, String senderId, String groupId, String avatar) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            boolean hide = prefs.getBoolean(PREF_HIDE, false);
            boolean showAvatar = prefs.getBoolean(PREF_AVATAR, true);
            boolean quickReply = prefs.getBoolean(PREF_REPLY, true);
            String safeTitle = cleanName(title);
            if (safeTitle.isEmpty()) safeTitle = "XChat";
            String heading = count > 1 ? safeTitle + " 等 " + count + " 条新消息" : safeTitle;
            String shownBody = body == null || body.isEmpty() ? "你有一条新消息" : body;
            if (hide) {
                heading = "XChat";
                shownBody = count > 1 ? "有 " + count + " 条新消息" : "你有一条新消息";
            }
            Intent launch = new Intent(context, MainActivity.class);
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent pending = PendingIntent.getActivity(context, 21, launch, pendingFlags());
            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(context, messageChannelId(context))
                    : new Notification.Builder(context);
            builder.setSmallIcon(android.R.drawable.stat_notify_chat)
                    .setContentTitle(heading == null || heading.isEmpty() ? "XChat" : heading)
                    .setContentText(shownBody)
                    .setAutoCancel(true)
                    .setContentIntent(pending);
            if (!hide) builder.setStyle(new Notification.BigTextStyle().bigText(shownBody));
            if (!hide && showAvatar) {
                android.graphics.Bitmap bitmap = decodeAvatar(avatar);
                if (bitmap != null) builder.setLargeIcon(bitmap);
            }
            if (quickReply && senderId != null && !senderId.isEmpty() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    String replyKey = "xingxing.reply";
                    android.app.RemoteInput remoteInput = new android.app.RemoteInput.Builder(replyKey)
                            .setLabel("回复 " + (hide ? "对方" : safeTitle))
                            .build();
                    Intent replyIntent = new Intent(context, ReplyReceiver.class);
                    replyIntent.setAction("com.xingxing.chat.REPLY");
                    replyIntent.putExtra("peerId", senderId);
                    replyIntent.putExtra("groupId", groupId == null ? "" : groupId);
                    int reqCode = 1000 + (Math.abs((senderId + "|" + (groupId == null ? "" : groupId)).hashCode()) % 50000);
                    int replyFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) replyFlags |= PendingIntent.FLAG_MUTABLE;
                    else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) replyFlags |= PendingIntent.FLAG_IMMUTABLE;
                    PendingIntent replyPending = PendingIntent.getBroadcast(context, reqCode, replyIntent, replyFlags);
                    Notification.Action replyAction = new Notification.Action.Builder(
                            android.graphics.drawable.Icon.createWithResource(context, android.R.drawable.ic_menu_send),
                            "回复", replyPending).addRemoteInput(remoteInput).build();
                    builder.addAction(replyAction);
                } catch (Exception ignored) {
                }
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                builder.setPriority(Notification.PRIORITY_MAX);
                builder.setDefaults(Notification.DEFAULT_SOUND | Notification.DEFAULT_VIBRATE);
                if (hide) builder.setVisibility(Notification.VISIBILITY_SECRET);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                builder.setVisibility(hide ? Notification.VISIBILITY_SECRET : Notification.VISIBILITY_PRIVATE);
            }
            builder.setCategory(Notification.CATEGORY_MESSAGE);
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.notify(ID_MESSAGE, builder.build());
            try {
                int unread = prefs.getInt("widget_unread", 0) + Math.max(1, count);
                prefs.edit().putInt("widget_unread", unread)
                        .putString("widget_preview", heading + "：" + shownBody).apply();
                XingxingWidget.update(context);
            } catch (Exception ignored) {
            }
        } catch (Exception ignored) {
        }
    }

    static void showCallNotification(Context context, String callerName, boolean video, String avatar) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String label = video ? "视频通话" : "语音通话";
            Intent launch = new Intent(context, MainActivity.class);
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            launch.putExtra("xingxing.incoming", true);
            PendingIntent pending = PendingIntent.getActivity(context, 31, launch, pendingFlags());
            Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? new Notification.Builder(context, CHANNEL_CALL)
                    : new Notification.Builder(context);
            builder.setSmallIcon(android.R.drawable.stat_notify_chat)
                    .setContentTitle(callerName + " 给你打来" + label)
                    .setContentText("点击打开XChat接听")
                    .setCategory(Notification.CATEGORY_CALL)
                    .setAutoCancel(true)
                    .setOngoing(true)
                    .setContentIntent(pending);
            // 安卓 14+ 默认不给全屏通知权限，没授权就退回高优先级横幅，避免来电不响
            boolean canFullScreen = true;
            if (Build.VERSION.SDK_INT >= 34) {
                // canUseFullScreenIntent 是安卓 14 的新方法，这里用反射调用，老编译环境也能过
                try {
                    NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                    java.lang.reflect.Method can = NotificationManager.class.getMethod("canUseFullScreenIntent");
                    Object value = nm == null ? null : can.invoke(nm);
                    if (value instanceof Boolean) canFullScreen = (Boolean) value;
                } catch (Throwable ignored) {}
            }
            if (canFullScreen) builder.setFullScreenIntent(pending, true);
            if (prefs.getBoolean(PREF_AVATAR, true)) {
                android.graphics.Bitmap bitmap = decodeAvatar(avatar);
                if (bitmap != null) builder.setLargeIcon(bitmap);
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                builder.setPriority(Notification.PRIORITY_MAX);
                builder.setVibrate(new long[]{0, 900, 700, 900});
            }
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.notify(ID_CALL, builder.build());
        } catch (Exception ignored) {
        }
    }

    /* ------------------------------- 来电铃声 ------------------------------- */

    /** 播放来电铃声：优先用用户自己导入的音频，没有就用系统铃声，循环响铃。 */
    void startRingtone() {
        startRingtone(getApplicationContext());
    }

    /** 到“我的”里试听一下当前铃声，响 8 秒自动停。 */
    static void preview(final Context context) {
        stopRingtone();
        final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());
        startRingtone(context);
        handler.postDelayed(new Runnable() {
            @Override
            public void run() {
                stopRingtone();
            }
        }, 8000);
    }

    static void startRingtone(Context context) {
        try {
            stopRingtone();
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String saved = prefs.getString(PREF_RINGTONE, "");
            Uri uri = saved == null || saved.isEmpty() ? null : Uri.parse(saved);
            if (uri != null) {
                try {
                    context.getContentResolver().openInputStream(uri).close();
                } catch (Exception missing) {
                    uri = null;
                }
            }
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) return;
            ringPlayer = new MediaPlayer();
            ringPlayer.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                    .build());
            ringPlayer.setDataSource(context, uri);
            ringPlayer.setLooping(true);
            ringPlayer.prepare();
            ringPlayer.start();
            ringStartedAt = System.currentTimeMillis();
        } catch (Exception ignored) {
        }
    }

    static void stopRingtone() {
        try {
            if (ringPlayer != null) {
                if (ringPlayer.isPlaying()) ringPlayer.stop();
                ringPlayer.release();
            }
        } catch (Exception ignored) {
        }
        ringPlayer = null;
        ringStartedAt = 0;
    }

    /** 试听当前自定义的提示音（没有设置就用系统默认提示音响一下）。 */
    static void previewTone(final Context context) {
        try {
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            String tone = prefs.getString(PREF_TONE, "");
            Uri uri = (tone == null || tone.isEmpty()) ? null : Uri.parse(tone);
            if (uri == null) uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            if (uri == null) return;
            final MediaPlayer player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build());
            player.setDataSource(context, uri);
            player.setOnCompletionListener(mp -> { try { mp.release(); } catch (Exception ignored) {} });
            player.prepare();
            player.start();
            new android.os.Handler(android.os.Looper.getMainLooper()).postDelayed(() -> { try { if (player.isPlaying()) player.stop(); player.release(); } catch (Exception ignored) {} }, 4000);
        } catch (Exception ignored) {
        }
    }

    /** 打开 App 时把横幅、来电通知和铃声都收起来（网页里有对应的界面）。 */
    public static void dismissAlerts(Context context) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                manager.cancel(ID_MESSAGE);
                manager.cancel(ID_CALL);
            }
        } catch (Exception ignored) {
        }
        stopRingtone();
    }

    /** 接听、拒绝或已进入网页通话界面后，把来电通知、铃声和缓存来电一起清掉。 */
    public static void clearCallAlert(Context context) {
        try {
            NotificationManager manager = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.cancel(ID_CALL);
        } catch (Exception ignored) {
        }
        stopRingtone();
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(PREF_PENDING_CALL).apply();
        } catch (Exception ignored) {
        }
    }

    public static void requestAlign(Context context) {
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PREF_ALIGN, true).apply();
        } catch (Exception ignored) {
        }
    }

    public static void clearSession(Context context) {
        try {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                    .remove(PREF_TOKEN).remove(PREF_USER).remove(PREF_BASE)
                    .putLong(PREF_AFTER, 0).putLong(PREF_SIGNAL, 0).putBoolean(PREF_ALIGN, true).apply();
            dismissAlerts(context);
            context.stopService(new Intent(context, NotifyService.class));
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onDestroy() {
        running = false;
        if (worker != null) worker.interrupt();
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
