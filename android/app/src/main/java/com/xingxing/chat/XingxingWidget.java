package com.xingxing.chat;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.widget.RemoteViews;

/** 桌面小组件：显示未读消息数和最近一条消息预览，点一下直接打开XChat。 */
public class XingxingWidget extends AppWidgetProvider {
    public static void update(Context context) {
        try {
            AppWidgetManager manager = AppWidgetManager.getInstance(context);
            if (manager == null) return;
            ComponentName name = new ComponentName(context, XingxingWidget.class);
            int[] ids = manager.getAppWidgetIds(name);
            if (ids == null || ids.length == 0) return;
            SharedPreferences prefs = context.getSharedPreferences("xingxing", Context.MODE_PRIVATE);
            int unread = prefs.getInt("widget_unread", 0);
            String preview = prefs.getString("widget_preview", "");
            Intent launch = new Intent(context, MainActivity.class);
            launch.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
            PendingIntent pending = PendingIntent.getActivity(context, 41, launch, flags);
            for (int id : ids) {
                RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_xingxing);
                views.setTextViewText(R.id.widget_title, "XChat");
                views.setTextViewText(R.id.widget_sub, unread > 0 ? (preview == null || preview.isEmpty() ? "有新消息" : preview) : "点一下打开聊天");
                views.setTextViewText(R.id.widget_badge, unread > 99 ? "99+" : String.valueOf(Math.max(0, unread)));
                views.setOnClickPendingIntent(R.id.widget_icon, pending);
                views.setOnClickPendingIntent(R.id.widget_title, pending);
                views.setOnClickPendingIntent(R.id.widget_sub, pending);
                views.setOnClickPendingIntent(R.id.widget_badge, pending);
                manager.updateAppWidget(id, views);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager appWidgetManager, int[] appWidgetIds) {
        update(context);
    }
}
