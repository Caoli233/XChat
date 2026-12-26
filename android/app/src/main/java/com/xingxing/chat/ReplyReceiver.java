package com.xingxing.chat;

import android.app.NotificationManager;
import android.app.RemoteInput;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/** 通知横幅上的「直接回复」：不打开 App，把输入框里的文字直接发回服务器。 */
public class ReplyReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null) return;
        CharSequence reply = null;
        try {
            android.os.Bundle results = RemoteInput.getResultsFromIntent(intent);
            if (results != null) reply = results.getCharSequence("xingxing.reply");
        } catch (Exception ignored) {
        }
        final String text = reply == null ? "" : reply.toString().trim();
        final Context app = context.getApplicationContext();
        final String peerId = intent.getStringExtra("peerId");
        final String groupId = intent.getStringExtra("groupId");
        try {
            NotificationManager manager = (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) manager.cancel(NotifyService.ID_MESSAGE);
        } catch (Exception ignored) {
        }
        if (text.isEmpty()) return;
        final PendingResult pending = goAsync();
        new Thread(() -> {
            boolean ok = false;
            try {
                SharedPreferences prefs = app.getSharedPreferences(NotifyService.PREFS, Context.MODE_PRIVATE);
                String token = prefs.getString(NotifyService.PREF_TOKEN, "");
                String base = prefs.getString(NotifyService.PREF_BASE, "");
                if (base == null || base.isEmpty()) base = MainActivity.CLOUD_URL;
                base = base.replaceAll("/+$", "");
                if (!token.isEmpty()) {
                    JSONObject body = new JSONObject();
                    if (groupId != null && !groupId.isEmpty()) body.put("groupId", Long.parseLong(groupId));
                    else body.put("toUserId", Long.parseLong(peerId));
                    body.put("text", text);
                    body.put("clientId", "nr-" + System.currentTimeMillis());
                    byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                    HttpURLConnection conn = (HttpURLConnection) new URL(base + "/api/messages").openConnection();
                    conn.setConnectTimeout(8000);
                    conn.setReadTimeout(10000);
                    conn.setRequestMethod("POST");
                    conn.setDoOutput(true);
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                    conn.setRequestProperty("Authorization", "Bearer " + token);
                    try (OutputStream out = conn.getOutputStream()) {
                        out.write(bytes);
                    }
                    int code = conn.getResponseCode();
                    conn.disconnect();
                    ok = code >= 200 && code < 300;
                }
            } catch (Exception ignored) {
            }
            final boolean done = ok;
            new Handler(Looper.getMainLooper()).post(() -> {
                try {
                    Toast.makeText(app, done ? "已回复" : "回复失败，请打开 App 再试", Toast.LENGTH_SHORT).show();
                } catch (Exception ignored) {
                }
            });
            try {
                pending.finish();
            } catch (Exception ignored) {
            }
        }, "xingxing-reply").start();
    }
}