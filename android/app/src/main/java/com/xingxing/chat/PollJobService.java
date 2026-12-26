package com.xingxing.chat;

import android.app.job.JobParameters;
import android.app.job.JobService;
import android.content.SharedPreferences;

/**
 * App 被划掉 / 被系统清理以后，系统大约每 15 分钟叫醒本任务一次：
 * 一方面直接把后台提醒服务拉起来，另一方面本任务自己立即查一次服务器，
 * 这样即便系统拦住了后台拉起服务，新消息 / 来电也一样能弹出提醒。
 */
public class PollJobService extends JobService {
    public static final int JOB_ID = 4101;

    @Override
    public boolean onStartJob(final JobParameters params) {
        final android.content.Context app = getApplicationContext();
        try {
            SharedPreferences prefs = app.getSharedPreferences(NotifyService.PREFS, MODE_PRIVATE);
            if (!prefs.getString(NotifyService.PREF_TOKEN, "").isEmpty()) {
                NotifyService.start(app);
                NotifyService.scheduleWatchdog(app);
                new Thread(() -> {
                    try {
                        NotifyService.pollOnce(app);
                    } catch (Exception ignored) {
                    } finally {
                        try { NotifyService.scheduleWatchdog(app); } catch (Exception ignoredToo) {}
                        jobFinished(params, false);
                    }
                }, "xingxing-job-poll").start();
                return true;
            }
        } catch (Exception ignored) {
        }
        jobFinished(params, false);
        return false;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
