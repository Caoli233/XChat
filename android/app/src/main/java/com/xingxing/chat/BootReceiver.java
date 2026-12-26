package com.xingxing.chat;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;

/** 开机或 App 更新后，把后台提醒服务重新拉起来，免得重开机就收不到消息。 */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        try {
            SharedPreferences prefs = context.getSharedPreferences("xingxing", Context.MODE_PRIVATE);
            String token = prefs.getString("notify_token", "");
            if (token == null || token.isEmpty()) return;
            NotifyService.startFromBoot(context);
            NotifyService.ensureJobScheduled(context);
        } catch (Exception ignored) {
        }
    }
}
