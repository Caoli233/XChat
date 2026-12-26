package com.xingxing.chat;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/**
 * 定时看护：不挂任何通知，隔一分半直接问一次服务器有没有新消息 / 来电，
 * 有就发横幅或来电弹窗，然后再排下一次。
 */
public class AlarmReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        final Context app = context.getApplicationContext();
        try {
            SharedPreferences prefs = app.getSharedPreferences("xingxing", Context.MODE_PRIVATE);
            String token = prefs.getString("notify_token", "");
            if (token == null || token.isEmpty()) return;
            NotifyService.scheduleWatchdog(app);
            final PendingResult result = goAsync();
            new Thread(() -> {
                try {
                    NotifyService.pollOnce(app);
                } catch (Exception ignored) {
                } finally {
                    result.finish();
                }
            }, "xingxing-alarm-poll").start();
        } catch (Exception ignored) {
            try {
                NotifyService.scheduleWatchdog(app);
            } catch (Exception ignoredToo) {
            }
        }
    }
}
