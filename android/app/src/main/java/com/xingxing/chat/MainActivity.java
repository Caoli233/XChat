package com.xingxing.chat;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.res.AssetManager;
import android.media.AudioManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.IOException;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import android.widget.FrameLayout;
import android.widget.Toast;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.ResolveInfo;
import android.provider.Settings;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.provider.OpenableColumns;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.view.WindowManager;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.View;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.PermissionRequest;
import android.webkit.JsPromptResult;
import android.webkit.JsResult;
import android.app.AlertDialog;
import android.widget.EditText;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

public class MainActivity extends Activity {
    private static final int REQUEST_NOTIFICATIONS = 21;
    private static final int REQUEST_MIC = 22;
    private static final int REQUEST_MEDIA = 26;
    private static final int REQUEST_FILE = 23;
    private static final int REQUEST_RINGTONE = 24;
    private static final int REQUEST_LOCATION = 27;
    private static final int REQUEST_NOTIFY_TONE = 25;
    private static final int REQUEST_BIO_CONFIRM = 9931;
    private static final String PREFS = "xingxing";
    private static final String PREF_CLOUD = "cloud_url";

    private WebView webView;
    private String cloudUrl = "";
    private PermissionRequest requestAudioPermission;
    private PermissionRequest pendingWebPermission;
    private android.webkit.GeolocationPermissions.Callback pendingGeoCallback;
    private String pendingGeoOrigin;
    private java.util.List<String> pendingWebResources = new java.util.ArrayList<>();
    private ValueCallback<Uri[]> filePathCallback;

    /** 默认服务器地址：构建时通过环境变量 XCHAT_SERVER_URL 指定；留空则使用内置本机服务器。 */
    public static final String CLOUD_URL = BuildConfig.DEFAULT_SERVER_URL == null ? "" : BuildConfig.DEFAULT_SERVER_URL;
    private static final String ADMIN_PATH = "/admin.html";

    /** 网页是否在前台：在前台时由网页自己弹提示，后台通知服务不重复通知。 */
    public static volatile boolean isForeground = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // 全屏沉浸：状态栏透明、内容顶到最上面；具体间距交给网页的 safe-area 处理
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            getWindow().setStatusBarContrastEnforced(false);
        }
        // 安卓 11+ 走真正的全面屏（edge-to-edge）：系统不再自己压缩窗口，键盘高度和底部安全区只由下面的一套监听处理，
        // 这样荣耀/华为/小米/OPPO/vivo 各家系统都不会出现「系统压一次 + 自己再压一次」导致的输入框上下跳动和黑边。
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                getWindow().setNavigationBarContrastEnforced(false);
            }
            getWindow().setNavigationBarColor(Color.parseColor("#070a1d"));
            applySystemBarIconStyle(true);
        } else {
            int systemUiFlags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                systemUiFlags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                getWindow().setNavigationBarColor(Color.WHITE);
                systemUiFlags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            } else {
                getWindow().setNavigationBarColor(Color.rgb(13, 79, 68));
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // 安卓 10：和 11+ 一样铺满全屏，导航栏/状态栏透明，避免底部多出一截黑边
                systemUiFlags |= View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
                getWindow().setStatusBarColor(Color.TRANSPARENT);
                getWindow().setNavigationBarColor(Color.TRANSPARENT);
                getWindow().setNavigationBarDividerColor(Color.TRANSPARENT);
            }
            getWindow().getDecorView().setSystemUiVisibility(systemUiFlags);
        }

        // 刘海/挖孔屏：内容延伸到切口两侧，交给网页的 safe-area 自己留白
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams cutout = getWindow().getAttributes();
            cutout.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(cutout);
        }

        rootBox = new FrameLayout(this);
        rootBox.setLayoutParams(new ViewGroup.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        rootBox.setBackgroundColor(Color.parseColor("#070a1d"));
        webView = new WebView(this);
        webView.setLayoutParams(new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT
        ));
        webView.setBackgroundColor(Color.parseColor("#070a1d"));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        rootBox.addView(webView);
        installScreenCaptureWatcher();
        installScreenshotObserver();
        checkWebViewVersion();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        // 选头像、发图片要从相册取图，必须允许读取 content:// 内容
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        // 发位置 / 共享位置要用定位
        settings.setGeolocationEnabled(true);
        // 固定网页字号比例，不跟随系统「字体大小/显示大小」把页面撑变形（界面缩放由网页自己的自适应比例负责）
        settings.setTextZoom(100);
        // 关闭系统强制深色（小米/华为等「深色模式」会把网页颜色反相，导致主题色差乱掉）
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                settings.setAlgorithmicDarkeningAllowed(false);
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                settings.setForceDark(WebSettings.FORCE_DARK_OFF);
            }
        } catch (Exception ignored) {
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);

        webView.setWebChromeClient(new WebChromeClient() {
            /** 网页里的 <input type="file">（换头像、发图片）要交给系统的相册选择器。 */
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    String[] accept = params != null ? params.getAcceptTypes() : null;
                    StringBuilder types = new StringBuilder();
                    if (accept != null) {
                        for (String item : accept) {
                            if (item == null) continue;
                            String one = item.trim();
                            if (one.isEmpty()) continue;
                            if (types.length() > 0) types.append(',');
                            types.append(one);
                            if (types.length() > 220) break;
                        }
                    }
                    String typeList = types.toString();
                    String single = typeList.isEmpty() ? "image/*" : typeList.split(",")[0];
                    Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    if (!typeList.isEmpty() && typeList.contains(",")) {
                        pick.setType("*/*");
                        pick.putExtra(Intent.EXTRA_MIME_TYPES, typeList.split(","));
                    } else {
                        pick.setType(single);
                    }
                    String title = single.startsWith("video/") ? "选择视频" : (single.startsWith("image/") ? "选择图片" : "选择文件");
                    startActivityForResult(Intent.createChooser(pick, title), REQUEST_FILE);
                    return true;
                } catch (Exception error) {
                    filePathCallback = null;
                    return false;
                }
            }

            /** 网页要定位（发位置 / 共享位置）：先要系统定位权限，再放行给网页。 */
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, android.webkit.GeolocationPermissions.Callback callback) {
                boolean fine = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
                boolean coarse = checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
                if (fine || coarse) {
                    callback.invoke(origin, true, false);
                    return;
                }
                pendingGeoCallback = callback;
                pendingGeoOrigin = origin;
                try {
                    requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, REQUEST_LOCATION);
                } catch (Exception error) {
                    pendingGeoCallback = null;
                    callback.invoke(origin, false, false);
                }
            }

            /** 语音通话要用麦克风：网页里的 getUserMedia 请求转成安卓权限。 */
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> grantWebPermission(request));
            }

            /** WebView 默认不支持网页里的 alert / confirm / prompt，会直接返回空，管理端按钮因此点了没反应。 */
            @Override
            public boolean onJsAlert(WebView view, String url, String message, final JsResult result) {
                try {
                    new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("好", (dialog, which) -> result.confirm())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                    return true;
                } catch (Exception error) {
                    return false;
                }
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, final JsResult result) {
                try {
                    new AlertDialog.Builder(MainActivity.this)
                        .setMessage(message)
                        .setPositiveButton("确定", (dialog, which) -> result.confirm())
                        .setNegativeButton("取消", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                    return true;
                } catch (Exception error) {
                    return false;
                }
            }

            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String defaultValue, final JsPromptResult result) {
                try {
                    final EditText input = new EditText(MainActivity.this);
                    input.setSingleLine(false);
                    input.setMinLines(1);
                    input.setText(defaultValue == null ? "" : defaultValue);
                    if (defaultValue != null) input.setSelection(input.getText().length());
                    new AlertDialog.Builder(MainActivity.this)
                        .setTitle(message == null ? "" : message)
                        .setView(input)
                        .setPositiveButton("确定", (dialog, which) -> result.confirm(input.getText().toString()))
                        .setNegativeButton("取消", (dialog, which) -> result.cancel())
                        .setOnCancelListener(dialog -> result.cancel())
                        .show();
                    return true;
                } catch (Exception error) {
                    return false;
                }
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            /** 页面脚本、样式等直接用安装包内置的最新版，/api 和实时连接仍走网络。 */
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                try {
                    Uri uri = request.getUrl();
                    if (!"GET".equalsIgnoreCase(request.getMethod()) || uri == null || uri.getHost() == null) {
                        return super.shouldInterceptRequest(view, request);
                    }
                    String path = uri.getPath();
                    if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
                    if (path.startsWith("/api/") || path.startsWith("/socket.io")) {
                        return super.shouldInterceptRequest(view, request);
                    }
                    String asset = path.startsWith("/") ? path.substring(1) : path;
                    InputStream stream = getAssets().open(asset);
                    return new WebResourceResponse(assetMime(asset), "utf-8", stream);
                } catch (IOException notBundled) {
                    return super.shouldInterceptRequest(view, request);
                } catch (Exception error) {
                    return super.shouldInterceptRequest(view, request);
                }
            }
        });
        setContentView(rootBox);
        applySystemBarIconStyle(true);
        watchKeyboardInsets();

        try {
            String token = getSharedPreferences(PREFS, MODE_PRIVATE).getString("notify_token", "");
            if (token != null && !token.isEmpty()) NotifyService.start(this);
        } catch (Exception ignored) {
        }
        String saved = getSharedPreferences(PREFS, MODE_PRIVATE).getString(PREF_CLOUD, "");
        cloudUrl = saved == null ? "" : saved.trim();
        if (cloudUrl.isEmpty()) cloudUrl = BuildConfig.ADMIN_BUILD ? CLOUD_URL + ADMIN_PATH : CLOUD_URL;
        boolean cloudMode = cloudUrl.startsWith("http://") || cloudUrl.startsWith("https://");

        if (cloudMode) {
            // 云端模式：不启动本机服务器，直接打开 Cloudflare 上部署的地址
            webView.addJavascriptInterface(new CloudBridge(), "XingxingNative");
            if (!BuildConfig.ADMIN_BUILD) requestNotificationPermission();
            stopService(new Intent(this, ChatService.class));
            if (savedInstanceState != null && webView.restoreState(savedInstanceState) != null) {
                return;
            }
            if (BuildConfig.ADMIN_BUILD) {
                // 管理端直接打开控制台页面，不走聊天外壳
                webView.loadUrl(cloudUrl.startsWith("http") ? cloudUrl : CLOUD_URL + ADMIN_PATH);
                return;
            }
            loadBundledShell(cloudUrl);
            return;
        }

        webView.addJavascriptInterface(new NativeBridge(), "XingxingNative");
        requestNotificationPermission();
        startServerAndLoad(savedInstanceState);
    }

    /** 从安装包读取 index.html，但页面基址仍是云端地址，接口请求照常走网络。 */
    private void loadBundledShell(String baseUrl) {
        try {
            InputStream in = getAssets().open("index.html");
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[8192];
            int n;
            while ((n = in.read(chunk)) > 0) buffer.write(chunk, 0, n);
            in.close();
            String html = new String(buffer.toByteArray(), "UTF-8");
            String base = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
            webView.loadDataWithBaseURL(base, html, "text/html", "utf-8", null);
        } catch (Exception error) {
            webView.loadUrl(baseUrl);
        }
    }

    private static String assetMime(String path) {
        String lower = path.toLowerCase();
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".mp3")) return "audio/mpeg";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    /* ------------------------------ 应用更新（走浏览器下载页） ------------------------------ */
    /* 4.19.4：不再在应用内下载并拉起安装 APK —— 去掉 REQUEST_INSTALL_PACKAGES 权限，
       避免荣耀 / 华为安全检测按“应用内安装其他应用”把安装包拦成风险应用。 */

    private void nativeToast(String text) {
        try {
            runOnUiThread(() -> Toast.makeText(this, text, Toast.LENGTH_SHORT).show());
        } catch (Exception ignored) {
        }
    }

    private void openUpdateInBrowser(String url) {
        String fallback = CLOUD_URL.isEmpty() ? "https://github.com/Caoli233/XChat/releases" : (CLOUD_URL + "/download.html");
        String target = (url == null || url.trim().isEmpty()) ? fallback : url.trim();
        try {
            if (target.startsWith("http") && target.toLowerCase().contains(".apk")) {
                int cut = target.lastIndexOf('/');
                if (cut > 8) target = target.substring(0, cut) + "/download.html";
            }
        } catch (Exception ignored) {}
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(target));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception error) {
            nativeToast("没有可用的浏览器，请手动访问 " + target);
        }
    }

    private boolean isKeyboardShown() {
        if (webView == null) return false;
        android.graphics.Rect frame = new android.graphics.Rect();
        webView.getWindowVisibleDisplayFrame(frame);
        return getWindow().getDecorView().getHeight() - frame.bottom > dpToPx(120);
    }

    private void saveCloudUrl(String url) {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(PREF_CLOUD, url).apply();
    }

    private void clearCloudUrl() {
        getSharedPreferences(PREFS, MODE_PRIVATE).edit().remove(PREF_CLOUD).apply();
    }

    /** 先把内置服务器拉起来，再让界面连本地地址。 */
    private void startServerAndLoad(Bundle savedInstanceState) {
        if (savedInstanceState == null) {
            webView.loadDataWithBaseURL(null,
                "<html><body style=\"margin:0;background:#080a18\"></body></html>", "text/html", "utf-8", null);
        } else {
            webView.restoreState(savedInstanceState);
        }

        Intent service = new Intent(this, ChatService.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(service);
        } else {
            startService(service);
        }

        new Thread(() -> {
            final boolean ok = ChatServerHost.start(getApplicationContext());
            runOnUiThread(() -> {
                if (isFinishing() || webView == null) return;
                if (ok) {
                    webView.loadUrl("http://127.0.0.1:" + ChatServerHost.getPort() + "/");
                } else {
                    showStartupError();
                }
            });
        }, "xingxing-server-start").start();
    }

    private void showStartupError() {
        String error = ChatServerHost.getLastError();
        String safe = error == null ? "" : error.replace("&", "&amp;").replace("<", "&lt;");
        String html = "<html><head><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
            + "<style>body{font-family:sans-serif;background:#f5f8f6;color:#17231f;padding:32px 22px;line-height:1.7}"
            + "h1{font-size:19px}code{background:#e5f3ee;padding:2px 6px;border-radius:6px;font-size:12px}</style></head>"
            + "<body><h1>服务器没能启动</h1>"
            + "<p>请先完全关闭 App 再重新打开。如果一直这样，可能是这个手机的端口都被占用了。</p>"
            + "<p>错误信息：<code>" + safe + "</code></p></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) return;
        requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFICATIONS);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQUEST_RINGTONE) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri uri = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception ignored) {
                }
                String name = "我的铃声";
                try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (index >= 0) {
                            String value = cursor.getString(index);
                            if (value != null && !value.isEmpty()) name = value;
                        }
                    }
                } catch (Exception ignored) {
                }
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putString("notify_ringtone", uri.toString())
                        .putString("notify_ringtone_name", name).apply();
                final String finalName = name;
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript("window.xingxingRingtoneChanged && window.xingxingRingtoneChanged(" + org.json.JSONObject.quote(finalName) + ")", null);
                    }
                });
            }
            return;
        }
        if (requestCode == REQUEST_NOTIFY_TONE) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri uri = data.getData();
                try {
                    getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
                } catch (Exception ignored) {
                }
                String name = "我的提示音";
                try (Cursor cursor = getContentResolver().query(uri, null, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) {
                        int index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (index >= 0) {
                            String value = cursor.getString(index);
                            if (value != null && !value.isEmpty()) name = value;
                        }
                    }
                } catch (Exception ignored) {
                }
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putString("notify_tone", uri.toString())
                        .putString("notify_tone_name", name).apply();
                try { NotifyService.refreshChannels(this); } catch (Exception ignored) {}
                try { NotifyService.previewTone(this); } catch (Exception ignored) {}
                final String finalName = name;
                runOnUiThread(() -> {
                    if (webView != null) {
                        webView.evaluateJavascript("window.xingxingNotifySoundChanged && window.xingxingNotifySoundChanged(" + org.json.JSONObject.quote(finalName) + ")", null);
                    }
                });
            }
            return;
        }
        if (requestCode == REQUEST_BIO_CONFIRM) {
            if (resultCode == RESULT_OK) {
                String bioPin = bioDecryptPin();
                if (bioPin != null) bioCallback(true, bioPin); else bioCallback(false, null);
            } else {
                bioCallback(false, null);
            }
            return;
        }
        if (requestCode == REQUEST_FILE) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
            if (filePathCallback != null) {
                filePathCallback.onReceiveValue(result);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** 网页里的 getUserMedia 请求：语音要麦克风、视频要摄像头，缺哪个就现申请哪个。 */
    private void grantWebPermission(PermissionRequest request) {
        try {
            java.util.List<String> wanted = new java.util.ArrayList<>();
            java.util.List<String> needed = new java.util.ArrayList<>();
            for (String resource : request.getResources()) {
                if ("android.webkit.resource.AUDIO_CAPTURE".equals(resource)) {
                    wanted.add(resource);
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.RECORD_AUDIO);
                } else if ("android.webkit.resource.VIDEO_CAPTURE".equals(resource)) {
                    wanted.add(resource);
                    if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) needed.add(Manifest.permission.CAMERA);
                }
            }
            if (wanted.isEmpty()) {
                request.deny();
                return;
            }
            if (!needed.isEmpty()) {
                pendingWebPermission = request;
                pendingWebResources = wanted;
                requestPermissions(needed.toArray(new String[0]), REQUEST_MEDIA);
                return;
            }
            request.grant(wanted.toArray(new String[0]));
        } catch (Exception error) {
            try {
                request.deny();
            } catch (Exception ignored) {
            }
        }
    }

    private boolean hasCamera() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasMic() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean canNotify() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return true;
        return checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean ignoringBattery() {
        try {
            PowerManager manager = (PowerManager) getSystemService(Context.POWER_SERVICE);
            return manager == null || manager.isIgnoringBatteryOptimizations(getPackageName());
        } catch (Exception error) {
            return false;
        }
    }

    private boolean canExactAlarm() {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true;
            android.app.AlarmManager manager = (android.app.AlarmManager) getSystemService(Context.ALARM_SERVICE);
            return manager != null && manager.canScheduleExactAlarms();
        } catch (Exception error) {
            return false;
        }
    }

    /** 荣耀 / 华为的“应用启动管理”在系统管家里面，不同版本类名不一样，挨个试。 */
    private void openAutoStartSettings() {
        String[][] candidates = {
                {"com.hihonor.systemmanager", "com.hihonor.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
                {"com.hihonor.systemmanager", "com.hihonor.systemmanager.mainscreen.MainScreenActivity"},
                {"com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"},
                {"com.huawei.systemmanager", "com.huawei.systemmanager.optimize.process.ProtectActivity"},
                {"com.huawei.systemmanager", "com.huawei.systemmanager.appcontrol.activity.StartupAppControlActivity"}
        };
        for (String[] candidate : candidates) {
            try {
                Intent intent = new Intent();
                intent.setComponent(new android.content.ComponentName(candidate[0], candidate[1]));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
                return;
            } catch (Exception ignored) {
            }
        }
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception ignored) {
        }
    }

    private void openExactAlarmSettings() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                startActivity(new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:" + getPackageName())));
                return;
            }
        } catch (Exception ignored) {
        }
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
        } catch (Exception ignored) {
        }
    }

    /** 一把梭：把通知、摄像头、麦克风缺的全申请一遍。 */
    private void requestAllPermissions() {
        runOnUiThread(() -> {
            java.util.List<String> wanted = new java.util.ArrayList<>();
            if (!hasMic()) wanted.add(Manifest.permission.RECORD_AUDIO);
            if (!hasCamera()) wanted.add(Manifest.permission.CAMERA);
            if (!canNotify() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) wanted.add(Manifest.permission.POST_NOTIFICATIONS);
            if (wanted.isEmpty()) {
                if (!ignoringBattery()) requestBatteryDialog();
                return;
            }
            requestPermissions(wanted.toArray(new String[0]), REQUEST_MEDIA);
        });
    }

    private void requestMediaPermissionsOnly() {
        runOnUiThread(() -> {
            java.util.List<String> wanted = new java.util.ArrayList<>();
            if (!hasMic()) wanted.add(Manifest.permission.RECORD_AUDIO);
            if (!hasCamera()) wanted.add(Manifest.permission.CAMERA);
            if (wanted.isEmpty()) return;
            requestPermissions(wanted.toArray(new String[0]), REQUEST_MEDIA);
        });
    }

    private void requestBatteryDialog() {
        try {
            startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
        } catch (Exception error) {
            try {
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_MEDIA && pendingWebPermission != null) {
            java.util.List<String> grantedResources = new java.util.ArrayList<>();
            for (String resource : pendingWebResources) {
                if ("android.webkit.resource.AUDIO_CAPTURE".equals(resource) && hasMic()) grantedResources.add(resource);
                if ("android.webkit.resource.VIDEO_CAPTURE".equals(resource) && hasCamera()) grantedResources.add(resource);
            }
            try {
                if (grantedResources.isEmpty()) pendingWebPermission.deny();
                else pendingWebPermission.grant(grantedResources.toArray(new String[0]));
            } catch (Exception ignored) {
            }
            pendingWebPermission = null;
            pendingWebResources = new java.util.ArrayList<>();
            return;
        }
        if (requestCode == REQUEST_LOCATION) {
            boolean allowed = checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                    || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            if (pendingGeoCallback != null) {
                try {
                    pendingGeoCallback.invoke(pendingGeoOrigin, allowed, false);
                } catch (Exception ignored) {
                }
            }
            pendingGeoCallback = null;
            pendingGeoOrigin = null;
            return;
        }
        if (requestCode == REQUEST_MEDIA) {
            // 权限中心里点的“一键申请”，申请完顺手把电池优化也问一下
            if (!hasMic() || !hasCamera()) {
                runOnUiThread(() -> {});
            } else if (!ignoringBattery()) {
                requestBatteryDialog();
            }
            return;
        }
        if (requestCode != REQUEST_MIC || requestAudioPermission == null) return;
        boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
        try {
            if (granted) requestAudioPermission.grant(new String[]{"android.webkit.resource.AUDIO_CAPTURE"});
            else requestAudioPermission.deny();
        } catch (Exception ignored) {
        }
        requestAudioPermission = null;
    }

    /** 深色主题用浅色状态栏/导航栏图标，浅色主题用深色图标。 */
    @JavascriptInterface
    public void setStatusBarLight(boolean lightIcons) {
        runOnUiThread(() -> applySystemBarIconStyle(lightIcons));
    }

    /** 统一设置状态栏与导航栏图标颜色；安卓 11+ 用 WindowInsetsController，旧系统用旧标志位。 */
    private void applySystemBarIconStyle(boolean lightIcons) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                android.view.WindowInsetsController controller = getWindow().getInsetsController();
                if (controller != null) {
                    int mask = android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                            | android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    controller.setSystemBarsAppearance(lightIcons ? 0 : mask, mask);
                }
                return;
            }
            int flags = getWindow().getDecorView().getSystemUiVisibility();
            flags |= View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags = lightIcons ? (flags & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                                   : (flags | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                flags = lightIcons ? (flags & ~View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR)
                                   : (flags | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            }
            getWindow().getDecorView().setSystemUiVisibility(flags);
        } catch (Exception ignored) {
        }
    }

    private FrameLayout rootBox = null;
    private int lastKeyboardHeight = 0;
    private int lastNavInsetPx = 0;
    private boolean imeVisible = false;
    private String lastSentInsetsKey = "";

    private int dpToPx(float dp) {
        return Math.round(dp * getResources().getDisplayMetrics().density);
    }

    /**
     * 键盘避让：每个系统版本只认一个数据源，绝不两套高度互相打架。
     * - 安卓 11+：窗口是全面屏（setDecorFitsSystemWindows(false)），系统不会自己压窗口；这里只读 insets 里的键盘高度，
     *   底边距严格等于键盘高度（键盘收起时底边距为 0，底部安全区由网页 --safe-bottom 自己留）。
     * - 安卓 10 及以下：继续看可见区域；若是系统已经压缩过窗口，算出来的差值为 0，天然不会重复避让。
     */
    private void watchKeyboardInsets() {
        if (rootBox == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            rootBox.setOnApplyWindowInsetsListener((v, insets) -> {
                int ime = 0;
                int nav = lastNavInsetPx;
                try {
                    ime = insets.getInsets(android.view.WindowInsets.Type.ime()).bottom;
                    nav = insets.getInsets(android.view.WindowInsets.Type.navigationBars()).bottom;
                } catch (Exception ignored) {
                }
                lastNavInsetPx = nav;
                applyKeyboardHeight(ime);
                notifyWebInsets(false);
                return insets;
            });
            try { rootBox.requestApplyInsets(); } catch (Exception ignored) {}
        } else {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                // 安卓 10 没有 WindowInsets.Type，用手势/导航栏的稳定内边距估一下
                rootBox.setOnApplyWindowInsetsListener((v, insets) -> {
                    try {
                        int stable = insets.getStableInsetBottom();
                        lastNavInsetPx = (stable >= dpToPx(8) && stable <= dpToPx(80)) ? stable : 0;
                        notifyWebInsets(false);
                    } catch (Exception ignored) {
                    }
                    return insets;
                });
                try { rootBox.requestApplyInsets(); } catch (Exception ignored) {}
            }
            final View decor = getWindow().getDecorView();
            decor.getViewTreeObserver().addOnGlobalLayoutListener(() -> {
                if (webView == null || rootBox == null) return;
                try {
                    android.graphics.Rect frame = new android.graphics.Rect();
                    decor.getWindowVisibleDisplayFrame(frame);
                    int hidden = decor.getHeight() - frame.bottom;
                    int nav = getNavigationBarHeightPx();
                    if (nav > 0 && hidden > nav + dpToPx(100)) hidden -= nav;
                    if (hidden < dpToPx(120)) hidden = 0;
                    applyKeyboardHeight(hidden);
                } catch (Exception ignored) {
                }
            });
        }
    }

    private void applyKeyboardHeight(int hidden) {
        if (rootBox == null) return;
        if (hidden < 0) hidden = 0;
        if (hidden > 0 && hidden < dpToPx(120)) hidden = 0;
        int max = getResources().getDisplayMetrics().heightPixels * 3 / 4;
        if (hidden > max) hidden = max;
        // 2px 以内的抖动直接忽略，避免底部内边距反复重排
        if (Math.abs(hidden - lastKeyboardHeight) < 2) {
            updateImeVisible(hidden);
            return;
        }
        lastKeyboardHeight = hidden;
        rootBox.setPadding(0, 0, 0, hidden);
        updateImeVisible(hidden);
    }

    private void updateImeVisible(int hidden) {
        boolean open = hidden > 0;
        if (open == imeVisible) return;
        imeVisible = open;
        notifyWebInsets(true);
    }

    /** 通知网页当前底部安全区（手势条高度）与键盘是否弹起；只在变化时发一次。 */
    private void notifyWebInsets(boolean force) {
        if (webView == null) return;
        int bottomDp = imeVisible ? 0 : Math.round((lastNavInsetPx > 0 ? lastNavInsetPx : getNavigationBarHeightPx()) / getResources().getDisplayMetrics().density);
        String key = bottomDp + "/" + imeVisible;
        if (!force && key.equals(lastSentInsetsKey)) return;
        lastSentInsetsKey = key;
        final String js = "window.__xxInsets&&window.__xxInsets(" + bottomDp + "," + (imeVisible ? "true" : "false") + ");";
        try { webView.evaluateJavascript(js, null); } catch (Exception ignored) {}
    }

    /** 导航栏 / 手势条高度（px）。安卓 11+ 以系统 insets 为准，取不到时退回资源里的导航栏高度。 */
    private int getNavigationBarHeightPx() {
        if (lastNavInsetPx > 0) return lastNavInsetPx;
        try {
            int resId = getResources().getIdentifier("navigation_bar_height", "dimen", "android");
            if (resId > 0) return getResources().getDimensionPixelSize(resId);
        } catch (Exception ignored) {
        }
        return dpToPx(24);
    }

    /** 底部安全区高度（dp），网页启动时用它设置 --safe-bottom。 */
    @JavascriptInterface
    public int getBottomInsetHeight() {
        if (imeVisible) return 0;
        float density = getResources().getDisplayMetrics().density;
        return Math.max(0, Math.round(getNavigationBarHeightPx() / density));
    }

    /** 网页把当前主题的底色告诉原生：底部/键盘动画期间露出的区域与页面同色，不再出现黑边。 */
    @JavascriptInterface
    public void setPageColor(String color) {
        if (color == null) return;
        final String value = color.trim();
        runOnUiThread(() -> {
            try {
                int c = Color.parseColor(value);
                if (rootBox != null) rootBox.setBackgroundColor(c);
                if (webView != null) webView.setBackgroundColor(c);
                getWindow().setNavigationBarColor(c);
            } catch (Exception ignored) {
            }
        });
    }

    /** 状态栏高度（px），网页用它给顶栏留出安全区，避免被状态栏盖住。 */
    @JavascriptInterface
    public int getStatusBarHeight() {
        float density = getResources().getDisplayMetrics().density;
        int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
        int px = resId > 0 ? getResources().getDimensionPixelSize(resId) : Math.round(24 * density);
        return Math.max(1, Math.round(px / density));
    }

    /* -------------------- 4.0.0：硬件安全区 + 防录屏 -------------------- */

    private static final String SECURE_PREFS = "xchat_secure";
    private static final String SECURE_ALIAS = "xchat_secure_aes_v1";
    private static boolean strongBoxTried = false;
    private static boolean strongBoxOk = false;

    private SharedPreferences securePrefs() {
        return getSharedPreferences(SECURE_PREFS, MODE_PRIVATE);
    }

    /** 在 Android Keystore 里拿一把 AES-256 密钥，能用 StrongBox 就放进独立安全芯片。 */
    private synchronized SecretKey secureKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(SECURE_ALIAS)) {
            return (SecretKey) store.getKey(SECURE_ALIAS, null);
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        KeyGenParameterSpec.Builder builder = new KeyGenParameterSpec.Builder(SECURE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && !strongBoxTried) {
            strongBoxTried = true;
            try {
                builder.setIsStrongBoxBacked(true);
                generator.init(builder.build());
                SecretKey key = generator.generateKey();
                strongBoxOk = true;
                return key;
            } catch (Exception ignored) {
                generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
                strongBoxOk = false;
                builder = new KeyGenParameterSpec.Builder(SECURE_ALIAS,
                        KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256);
            }
        }
        generator.init(builder.build());
        return generator.generateKey();
    }

    @JavascriptInterface
    public boolean secureAvailable() {
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            secureKey();
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    /** 加密后写进独立的 SharedPreferences（文件里只有密文，钥匙在 Keystore）。 */
    @JavascriptInterface
    public boolean secureSet(String name, String value) {
        if (name == null || value == null) return false;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, secureKey());
            byte[] iv = cipher.getIV();
            byte[] body = cipher.doFinal(value.getBytes("UTF-8"));
            byte[] merged = new byte[iv.length + body.length];
            System.arraycopy(iv, 0, merged, 0, iv.length);
            System.arraycopy(body, 0, merged, iv.length, body.length);
            String stored = Base64.encodeToString(merged, Base64.NO_WRAP);
            securePrefs().edit().putString(name, stored).apply();
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    @JavascriptInterface
    public String secureGet(String name) {
        if (name == null) return "";
        try {
            String stored = securePrefs().getString(name, null);
            if (stored == null) return "";
            byte[] merged = Base64.decode(stored, Base64.NO_WRAP);
            if (merged.length < 29) return "";
            byte[] iv = new byte[12];
            System.arraycopy(merged, 0, iv, 0, 12);
            byte[] body = new byte[merged.length - 12];
            System.arraycopy(merged, 12, body, 0, body.length);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, secureKey(), new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(body), "UTF-8");
        } catch (Exception error) {
            return "";
        }
    }

    @JavascriptInterface
    public boolean secureDelete(String name) {
        if (name == null) return false;
        try {
            securePrefs().edit().remove(name).apply();
            return true;
        } catch (Exception error) {
            return false;
        }
    }

    @JavascriptInterface
    public String secureInfo() {
        String backend = "AndroidKeyStore";
        try {
            if (strongBoxOk) backend = "StrongBox";
            else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) backend = "AndroidKeyStore(TEE)";
        } catch (Exception ignored) {}
        return "{\"available\":" + (secureAvailable() ? "true" : "false") + ",\"backend\":\"" + backend + "\"}";
    }

    /** 防录屏 / 防截屏：加上 FLAG_SECURE，系统截图和录屏都会是黑的。 */
    @JavascriptInterface
    public boolean setSecureFlag(boolean on) {
        runOnUiThread(() -> {
            if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
        return true;
    }

    /**
     * 页面用了 ES2020 语法，需要 Chrome/WebView 80 以上。
     * 安卓 10 自带的是 74 左右，如果系统 WebView 长期没更新，这里直接提示去更新，避免只看到一片空白。
     */
    private void checkWebViewVersion() {
        try {
            String ua = webView.getSettings().getUserAgentString();
            java.util.regex.Matcher matcher = java.util.regex.Pattern.compile("Chrome/(\\d+)").matcher(ua == null ? "" : ua);
            if (!matcher.find()) return;
            int major = Integer.parseInt(matcher.group(1));
            if (major >= 80) return;
            new android.app.AlertDialog.Builder(this)
                    .setTitle("系统组件太旧")
                    .setMessage("这台手机的网页组件（Android System WebView）版本是 " + major + "，低于 XChat 需要的 80。\n\n去应用商店更新「Android System WebView」或「Chrome」后重开即可；更新不了就先用网页版聊天。")
                    .setPositiveButton("去更新", (dialog, which) -> {
                        try {
                            Intent store = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=com.google.android.webview"));
                            startActivity(store);
                        } catch (Exception error) {
                            try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.google.android.webview"))); } catch (Exception ignored) {}
                        }
                    })
                    .setNegativeButton("知道了", null)
                    .show();
        } catch (Throwable ignored) {}
    }

    /**
     * 安卓 14+ 允许监听“有人按了截屏键”。这里用反射挂上去：
     * 低版本没有这个 API 就自动跳过（那些系统本来就拦得住截图，但没法感知按键）。
     */
    private void installScreenCaptureWatcher() {
        try {
            Class<?> callbackClass = Class.forName("android.window.ScreenCaptureCallback");
            java.lang.reflect.Method register = android.app.Activity.class.getMethod("registerScreenCaptureCallback", java.util.concurrent.Executor.class, callbackClass);
            Object callback = java.lang.reflect.Proxy.newProxyInstance(
                    getClassLoader(), new Class<?>[]{callbackClass},
                    (proxy, method, args) -> {
                        if ("onScreenCaptured".equals(method.getName())) {
                            runOnUiThread(() -> {
                                try {
                                    if (webView != null) webView.evaluateJavascript("window.__xxShotAttempt && window.__xxShotAttempt()", null);
                                } catch (Throwable ignored) {}
                            });
                        }
                        return null;
                    });
            register.invoke(this, getMainExecutor(), callback);
        } catch (Throwable ignored) {}
    }

    /* ==================== 截屏自动检测（安卓 10 及以上） ====================
       安卓 14 有系统回调，直接知道“刚按了截屏”；10–13 没有这个接口，
       就盯系统相册：系统截屏一定会往 MediaStore 里写一张 Screenshot_ 开头的图，
       看到新图就当作截屏，自动向对方发申请。 */
    private android.database.ContentObserver shotObserver;
    private long lastShotImageId = -1;
    private long lastShotSignalAt = 0;
    private boolean askedShotPermission = false;

    private boolean canReadShots() {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                return checkSelfPermission("android.permission.READ_MEDIA_IMAGES") == PackageManager.PERMISSION_GRANTED;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private void ensureShotPermission() {
        try {
            if (askedShotPermission || canReadShots()) return;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return;
            askedShotPermission = true;
            String perm = Build.VERSION.SDK_INT >= 33 ? "android.permission.READ_MEDIA_IMAGES" : Manifest.permission.READ_EXTERNAL_STORAGE;
            requestPermissions(new String[]{perm}, 4121);
        } catch (Throwable ignored) {
        }
    }

    private void installScreenshotObserver() {
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || shotObserver != null) return;
            shotObserver = new android.database.ContentObserver(new android.os.Handler(android.os.Looper.getMainLooper())) {
                @Override
                public void onChange(boolean selfChange) {
                    checkLatestScreenshot();
                }

                @Override
                public void onChange(boolean selfChange, android.net.Uri uri) {
                    checkLatestScreenshot();
                }
            };
            getContentResolver().registerContentObserver(
                    android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, shotObserver);
            // 首屏稳定后再要权限，避免一进 APP 就弹窗
            rootBox.postDelayed(this::ensureShotPermission, 2600);
        } catch (Throwable ignored) {
        }
    }

    private void checkLatestScreenshot() {
        try {
            if (!isForeground || webView == null) return;
            long now = System.currentTimeMillis();
            if (now - lastShotSignalAt < 6000) return;
            if (!canReadShots()) {
                ensureShotPermission();
                return;
            }
            String[] cols = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
                    ? new String[]{
                        android.provider.MediaStore.Images.Media._ID,
                        android.provider.MediaStore.Images.Media.DISPLAY_NAME,
                        android.provider.MediaStore.Images.Media.DATE_ADDED,
                        android.provider.MediaStore.Images.Media.RELATIVE_PATH}
                    : new String[]{
                        android.provider.MediaStore.Images.Media._ID,
                        android.provider.MediaStore.Images.Media.DISPLAY_NAME,
                        android.provider.MediaStore.Images.Media.DATE_ADDED};
            android.database.Cursor cursor = getContentResolver().query(
                    android.provider.MediaStore.Images.Media.EXTERNAL_CONTENT_URI, cols, null, null,
                    android.provider.MediaStore.Images.Media.DATE_ADDED + " DESC");
            if (cursor == null) return;
            try {
                if (!cursor.moveToFirst()) return;
                long id = cursor.getLong(0);
                String name = cursor.isNull(1) ? "" : cursor.getString(1);
                long addedAt = cursor.isNull(2) ? 0 : cursor.getLong(2) * 1000L;
                String path = "";
                if (cols.length > 3 && !cursor.isNull(3)) path = cursor.getString(3);
                if (id == lastShotImageId) return;
                if (addedAt > 0 && now - addedAt > 25000) return;
                String probe = ((name == null ? "" : name) + " " + (path == null ? "" : path)).toLowerCase();
                boolean looksShot = probe.contains("screenshot") || probe.contains("screen_shot")
                        || probe.contains("screen-shot") || probe.contains("截屏") || probe.contains("截图")
                        || probe.contains("screencapture");
                if (!looksShot) return;
                lastShotImageId = id;
                lastShotSignalAt = now;
                runOnUiThread(() -> {
                    try {
                        if (webView != null) {
                            webView.evaluateJavascript("window.__xxShotAttempt && window.__xxShotAttempt('auto')", null);
                        }
                    } catch (Throwable ignored) {
                    }
                });
            } finally {
                cursor.close();
            }
        } catch (Throwable ignored) {
        }
    }

    /** 本机模式：网页通过 XingxingNative.info() 拿到邀请码和连接地址。 */
    /* ---- 4.16.0 应用锁：指纹 / 系统锁屏凭证解锁 ----
       PIN 用 AndroidKeyStore 里的 AES-GCM 密钥加密后存在本地；只有通过系统锁屏凭证确认
       （KeyguardManager.createConfirmDeviceCredentialIntent）之后才解密并交给网页走 guardOpen。 */
    private SecretKey bioKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias("xx_bio_key")) return (SecretKey) ks.getKey("xx_bio_key", null);
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        kg.init(new KeyGenParameterSpec.Builder("xx_bio_key", KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return kg.generateKey();
    }

    private boolean bioAvailable() {
        try {
            android.app.KeyguardManager km = (android.app.KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            return km != null && km.isDeviceSecure();
        } catch (Throwable t) { return false; }
    }

    private boolean bioEnable(String pin) {
        try {
            if (pin == null || !pin.matches("\\d{4}")) return false;
            SecretKey key = bioKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(pin.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            String blob = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
            return getSharedPreferences("xx_bio", MODE_PRIVATE).edit().putString("pin", blob).commit();
        } catch (Throwable t) { return false; }
    }

    private void bioDisable() {
        try { getSharedPreferences("xx_bio", MODE_PRIVATE).edit().remove("pin").apply(); } catch (Throwable ignored) {}
        try {
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (ks.containsAlias("xx_bio_key")) ks.deleteEntry("xx_bio_key");
        } catch (Throwable ignored) {}
    }

    private boolean bioHasPin() {
        try { return getSharedPreferences("xx_bio", MODE_PRIVATE).getString("pin", null) != null; } catch (Throwable t) { return false; }
    }

    private String bioDecryptPin() {
        try {
            String blob = getSharedPreferences("xx_bio", MODE_PRIVATE).getString("pin", null);
            if (blob == null) return null;
            String[] parts = blob.split(":");
            if (parts.length != 2) return null;
            byte[] iv = Base64.decode(parts[0], Base64.NO_WRAP);
            byte[] ct = Base64.decode(parts[1], Base64.NO_WRAP);
            KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
            ks.load(null);
            if (!ks.containsAlias("xx_bio_key")) return null;
            SecretKey key = (SecretKey) ks.getKey("xx_bio_key", null);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, iv));
            return new String(cipher.doFinal(ct), java.nio.charset.StandardCharsets.UTF_8);
        } catch (Throwable t) { return null; }
    }

    private void bioCallback(boolean ok, String pin) {
        final String js = (ok && pin != null)
                ? "window.__xxBioUnlock && window.__xxBioUnlock(" + org.json.JSONObject.quote(pin) + ")"
                : "window.__xxBioFail && window.__xxBioFail()";
        runOnUiThread(() -> { try { if (webView != null) webView.evaluateJavascript(js, null); } catch (Exception ignored) {} });
    }

    private void promptBio(final String title, final String subtitle) {
        runOnUiThread(() -> {
            try {
                if (!bioHasPin()) { bioCallback(false, null); return; }
                android.app.KeyguardManager km = (android.app.KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
                if (km == null || !km.isDeviceSecure()) { bioCallback(false, null); return; }
                Intent intent = km.createConfirmDeviceCredentialIntent(
                        title == null || title.isEmpty() ? "解锁 XChat" : title,
                        subtitle == null ? "" : subtitle);
                if (intent == null) { bioCallback(false, null); return; }
                startActivityForResult(intent, REQUEST_BIO_CONFIRM);
            } catch (Throwable t) { bioCallback(false, null); }
        });
    }

    private final class NativeBridge {
        @JavascriptInterface
        public String info() {
            return ChatServerHost.infoJson();
        }

        /** 内置 GitHub：直接在本 App 里打开，走加速线路。 */
        @JavascriptInterface
        public void openGitHub(String url) {
            final String target = url == null ? "" : url.trim();
            runOnUiThread(() -> {
                Intent intent = new Intent(MainActivity.this, GitHubActivity.class);
                if (!target.isEmpty()) intent.putExtra("url", target);
                startActivity(intent);
            });
        }

        /** 4.19.4 起改走浏览器下载页：App 自身不再下载 / 拉起安装 APK。 */
        @JavascriptInterface
        public void downloadUpdate(String url) {
            runOnUiThread(() -> openUpdateInBrowser(url));
        }

        @JavascriptInterface
        public String updateProgress() {
            return "{\"state\":0,\"percent\":0}";
        }

        /** 旧版网页的兼容入口：同样打开浏览器下载页。 */
        @JavascriptInterface
        public void installUpdate() {
            runOnUiThread(() -> openUpdateInBrowser(null));
        }

        @JavascriptInterface
        public boolean canInstall() {
            return true;
        }

        /** 用户在本机模式下选择改用云端服务器。 */
        @JavascriptInterface
        public void setCloudUrl(String url) {
            if (url == null) return;
            final String clean = url.trim();
            if (!clean.startsWith("http://") && !clean.startsWith("https://")) return;
            saveCloudUrl(clean);
            runOnUiThread(() -> recreate());
        }


        @JavascriptInterface
        public boolean secureAvailable() { return MainActivity.this.secureAvailable(); }

        @JavascriptInterface
        public boolean secureSet(String name, String value) { return MainActivity.this.secureSet(name, value); }

        @JavascriptInterface
        public String secureGet(String name) { return MainActivity.this.secureGet(name); }

        @JavascriptInterface
        public boolean secureDelete(String name) { return MainActivity.this.secureDelete(name); }

        @JavascriptInterface
        public String secureInfo() { return MainActivity.this.secureInfo(); }

        @JavascriptInterface
        public boolean bioAvailable() { return MainActivity.this.bioAvailable(); }

        @JavascriptInterface
        public boolean bioHasPin() { return MainActivity.this.bioHasPin(); }

        @JavascriptInterface
        public boolean bioEnable(String pin) { return MainActivity.this.bioEnable(pin); }

        @JavascriptInterface
        public void bioDisable() { MainActivity.this.bioDisable(); }

        @JavascriptInterface
        public void promptBio(String title, String subtitle) { MainActivity.this.promptBio(title, subtitle); }

        @JavascriptInterface
        public boolean setSecureFlag(boolean on) { return MainActivity.this.setSecureFlag(on); }

        @JavascriptInterface
        public int getStatusBarHeight() {
            return MainActivity.this.getStatusBarHeight();
        }

        @JavascriptInterface
        public int getBottomInsetHeight() {
            return MainActivity.this.getBottomInsetHeight();
        }

        @JavascriptInterface
        public boolean setStatusBarLight(boolean lightIcons) {
            MainActivity.this.setStatusBarLight(lightIcons);
            return true;
        }

        @JavascriptInterface
        public void setPageColor(String color) {
            MainActivity.this.setPageColor(color);
        }
    }

    /** 云端模式：网页登录后把登录令牌交给原生后台通知服务；另保留“回到本机服务器”入口。 */
    private final class CloudBridge {
        /** 内置 GitHub：直接在本 App 里打开，走加速线路。 */
        @JavascriptInterface
        public void openGitHub(String url) {
            final String target = url == null ? "" : url.trim();
            runOnUiThread(() -> {
                Intent intent = new Intent(MainActivity.this, GitHubActivity.class);
                if (!target.isEmpty()) intent.putExtra("url", target);
                startActivity(intent);
            });
        }

        /** 4.19.4 起改走浏览器下载页：App 自身不再下载 / 拉起安装 APK。 */
        @JavascriptInterface
        public void downloadUpdate(String url) {
            runOnUiThread(() -> openUpdateInBrowser(url));
        }

        @JavascriptInterface
        public String updateProgress() {
            return "{\"state\":0,\"percent\":0}";
        }

        /** 旧版网页的兼容入口：同样打开浏览器下载页。 */
        @JavascriptInterface
        public void installUpdate() {
            runOnUiThread(() -> openUpdateInBrowser(null));
        }

        @JavascriptInterface
        public boolean canInstall() {
            return true;
        }


        @JavascriptInterface
        public boolean secureAvailable() { return MainActivity.this.secureAvailable(); }

        @JavascriptInterface
        public boolean secureSet(String name, String value) { return MainActivity.this.secureSet(name, value); }

        @JavascriptInterface
        public String secureGet(String name) { return MainActivity.this.secureGet(name); }

        @JavascriptInterface
        public boolean secureDelete(String name) { return MainActivity.this.secureDelete(name); }

        @JavascriptInterface
        public String secureInfo() { return MainActivity.this.secureInfo(); }

        @JavascriptInterface
        public boolean bioAvailable() { return MainActivity.this.bioAvailable(); }

        @JavascriptInterface
        public boolean bioHasPin() { return MainActivity.this.bioHasPin(); }

        @JavascriptInterface
        public boolean bioEnable(String pin) { return MainActivity.this.bioEnable(pin); }

        @JavascriptInterface
        public void bioDisable() { MainActivity.this.bioDisable(); }

        @JavascriptInterface
        public void promptBio(String title, String subtitle) { MainActivity.this.promptBio(title, subtitle); }

        @JavascriptInterface
        public boolean setSecureFlag(boolean on) { return MainActivity.this.setSecureFlag(on); }

        @JavascriptInterface
        public int getStatusBarHeight() {
            float density = getResources().getDisplayMetrics().density;
            int resId = getResources().getIdentifier("status_bar_height", "dimen", "android");
            int px = resId > 0 ? getResources().getDimensionPixelSize(resId) : Math.round(24 * density);
            return Math.max(1, Math.round(px / density));
        }

        @JavascriptInterface
        public boolean setStatusBarLight(boolean lightIcons) {
            MainActivity.this.setStatusBarLight(lightIcons);
            return true;
        }

        @JavascriptInterface
        public int getBottomInsetHeight() {
            return MainActivity.this.getBottomInsetHeight();
        }

        @JavascriptInterface
        public void setPageColor(String color) {
            MainActivity.this.setPageColor(color);
        }

        @JavascriptInterface
        public String info() {
            // 开源版允许在登录页和设置页里修改服务器地址
            return "{\"mode\":\"cloud\"}";
        }

        @JavascriptInterface
        public void setSession(String baseUrl, String token, String userId, String nickname) {
            if (token == null || token.isEmpty()) return;
            try {
                SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                String old = prefs.getString("notify_token", "");
                SharedPreferences.Editor editor = prefs.edit();
                editor.putString("notify_token", token);
                editor.putString("notify_user", userId == null ? "" : userId);
                editor.putString("notify_base", baseUrl == null ? "" : baseUrl);
                if (!token.equals(old)) {
                    editor.putLong("notify_after", 0).putLong("notify_signal", 0).putBoolean("notify_align", true);
                }
                editor.apply();
                NotifyService.start(MainActivity.this);
            } catch (Exception ignored) {
            }
        }

        /** 让用户从手机里挑一个音频当来电铃声。 */
        @JavascriptInterface
        public void pickRingtone() {
            runOnUiThread(() -> {
                try {
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("audio/*");
                    pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    startActivityForResult(pick, REQUEST_RINGTONE);
                } catch (Exception error) {
                    runOnUiThread(() -> { });
                }
            });
        }

        @JavascriptInterface
        public String ringtoneInfo() {
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            String name = prefs.getString("notify_ringtone_name", "");
            String uri = prefs.getString("notify_ringtone", "");
            try {
                org.json.JSONObject object = new org.json.JSONObject();
                object.put("name", name == null ? "" : name);
                object.put("custom", uri != null && !uri.isEmpty());
                return object.toString();
            } catch (Exception error) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void clearRingtone() {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .remove("notify_ringtone").remove("notify_ringtone_name").apply();
            NotifyService.stopRingtone();
        }

        @JavascriptInterface
        public void previewRingtone() {
            try {
                NotifyService.preview(MainActivity.this);
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void clearSession() {
            try {
                NotifyService.clearSession(getApplicationContext());
            } catch (Exception ignored) {
            }
        }

        /** App 自己的版本信息，网页拿它和服务器上的最新版比。 */
        @JavascriptInterface
        public String appVersion() {
            return "{\"versionCode\":" + BuildConfig.VERSION_CODE + ",\"versionName\":\"" + BuildConfig.VERSION_NAME + "\"}";
        }

        /** 这个包对应的安装包下载地址（管理端和普通版各自不同，不对外暴露）。 */
        @JavascriptInterface
        public String updateUrl() {
            return CLOUD_URL + BuildConfig.UPDATE_PATH;
        }

        /** 用系统浏览器/下载器打开更新地址。 */
        @JavascriptInterface
        public void openUrl(String url) {
            if (url == null || url.isEmpty()) return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {
                }
            });
        }

        /** 通知权限、电池优化状态，网页里显示成“后台提醒”的开关状态。 */
        @JavascriptInterface
        public String notifyStatus() {
            boolean notifications = true;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                notifications = checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            }
            boolean ignoring = true;
            try {
                PowerManager manager = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (manager != null) ignoring = manager.isIgnoringBatteryOptimizations(getPackageName());
            } catch (Exception ignored) {
            }
            return "{\"notifications\":" + notifications + ",\"battery\":" + ignoring + "}";
        }

        @JavascriptInterface
        public void requestNotifications() {
            runOnUiThread(MainActivity.this::requestNotificationPermission);
        }

        /** 申请“不受电池优化限制”，这是国产手机后台不被清理的关键一步。 */
        @JavascriptInterface
        public void requestBatteryExemption() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                } catch (Exception error) {
                    try {
                        startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        /** 权限中心用的完整状态，网页按它显示每一项是“已开启”还是“去开启”。 */
        @JavascriptInterface
        public String permissionState() {
            org.json.JSONObject object = new org.json.JSONObject();
            try {
                object.put("notifications", canNotify());
                object.put("camera", hasCamera());
                object.put("microphone", hasMic());
                object.put("battery", ignoringBattery());
                object.put("exactAlarm", canExactAlarm());
                object.put("autostart", getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean("autostart_ok", false));
            } catch (Exception ignored) {
            }
            return object.toString();
        }

        /** 网页上的“一键申请全部权限”：通知 / 摄像头 / 麦克风 / 电池优化一次问完。 */
        @JavascriptInterface
        public void requestAppPermissions() {
            requestAllPermissions();
        }

        /** 只申请摄像头 + 麦克风，视频通话前也能手动点。 */
        @JavascriptInterface
        public void requestMediaPermissions() {
            requestMediaPermissionsOnly();
        }

        /** 跳到荣耀/华为的“应用启动管理”，让用户把自启动打开。 */
        @JavascriptInterface
        public void openAutoStartSettings() {
            runOnUiThread(MainActivity.this::openAutoStartSettings);
        }

        /** 跳到“允许设定精准闹钟”，后台定时唤醒才不会被拦。 */
        @JavascriptInterface
        public void openExactAlarmSettings() {
            runOnUiThread(MainActivity.this::openExactAlarmSettings);
        }

        @JavascriptInterface
        public void openNotificationSettings() {
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                    intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                    startActivity(intent);
                } catch (Exception ignored) {
                }
            });
        }

        /** 保存聊天里的图片到手机相册：网页把 base64 传进来，安卓写进相册。 */
        @JavascriptInterface
        public boolean saveImage(String base64, String fileName) {
            if (base64 == null || base64.isEmpty()) return false;
            String name = (fileName == null || fileName.isEmpty()) ? "xingxing-" + System.currentTimeMillis() + ".jpg" : fileName;
            try {
                byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, name);
                    values.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/XChat");
                    Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return saveImageToPublicDir(bytes, name);
                    try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                        if (out == null) return false;
                        out.write(bytes);
                    }
                    return true;
                }
                return saveImageToPublicDir(bytes, name);
            } catch (Exception error) {
                return false;
            }
        }

        /** 读取安装包内自带的素材（贴纸等），返回 data:image/...;base64 形式。 */
        @JavascriptInterface
        public String assetData(String path) {
            if (path == null) return "";
            String clean = path.trim();
            while (clean.startsWith("/")) clean = clean.substring(1);
            if (clean.isEmpty() || clean.contains("..")) return "";
            String mime = "application/octet-stream";
            String lower = clean.toLowerCase();
            if (lower.endsWith(".png")) mime = "image/png";
            else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) mime = "image/jpeg";
            else if (lower.endsWith(".webp")) mime = "image/webp";
            else if (lower.endsWith(".gif")) mime = "image/gif";
            else if (lower.endsWith(".svg")) mime = "image/svg+xml";
            else if (lower.endsWith(".mp3")) mime = "audio/mpeg";
            else if (lower.endsWith(".m4a")) mime = "audio/mp4";
            else if (lower.endsWith(".ogg")) mime = "audio/ogg";
            else if (lower.endsWith(".wav")) mime = "audio/wav";
            else if (lower.endsWith(".txt") || lower.endsWith(".md")) mime = "text/plain";
            else if (lower.endsWith(".json")) mime = "application/json";
            try {
                AssetManager assets = getAssets();
                try (InputStream in = assets.open(clean)) {
                    ByteArrayOutputStream out = new ByteArrayOutputStream();
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
                    return "data:" + mime + ";base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP);
                }
            } catch (Exception error) {
                return "";
            }
        }

        /** 小震动一下，用于新消息/来电提醒。 */
        @JavascriptInterface
        public void vibrate(int ms) {
            try {
                int duration = Math.max(10, Math.min(800, ms));
                Vibrator vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
                if (vibrator == null) return;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) vibrator.vibrate(VibrationEffect.createOneShot(duration, VibrationEffect.DEFAULT_AMPLITUDE));
                else vibrator.vibrate(duration);
            } catch (Exception ignored) {
            }
        }

        /** 通话时切换外放/听筒。 */
        @JavascriptInterface
        public void setSpeaker(boolean on) {
            runOnUiThread(() -> {
                try {
                    AudioManager manager = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
                    if (manager == null) return;
                    if (on) {
                        manager.setMode(AudioManager.MODE_IN_COMMUNICATION);
                        manager.setSpeakerphoneOn(true);
                    } else {
                        manager.setSpeakerphoneOn(false);
                        manager.setMode(AudioManager.MODE_NORMAL);
                    }
                } catch (Exception ignored) {
                }
            });
        }

        /** 通知隐私与样式开关：隐藏内容、显示头像、快捷回复、省流量。 */
        @JavascriptInterface
        public void setNotifyPrefs(String json) {
            if (json == null) return;
            try {
                org.json.JSONObject obj = new org.json.JSONObject(json);
                getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                        .putBoolean("pref_hide_content", obj.optBoolean("hideContent", false))
                        .putBoolean("pref_notify_avatar", obj.optBoolean("showAvatar", true))
                        .putBoolean("pref_notify_reply", obj.optBoolean("quickReply", true))
                        .putBoolean("pref_save_data", obj.optBoolean("saveData", false))
                        .apply();
                NotifyService.refreshChannels(getApplicationContext());
            } catch (Exception ignored) {
            }
        }

        /** 让用户从手机里挑一个音频当新消息提示音。 */
        @JavascriptInterface
        public void pickNotifySound() {
            runOnUiThread(() -> {
                try {
                    Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    pick.addCategory(Intent.CATEGORY_OPENABLE);
                    pick.setType("audio/*");
                    pick.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
                    startActivityForResult(pick, REQUEST_NOTIFY_TONE);
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public void clearNotifySound() {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .remove("notify_tone").remove("notify_tone_name").apply();
            NotifyService.refreshChannels(getApplicationContext());
        }

        @JavascriptInterface
        public String notifySoundInfo() {
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            String name = prefs.getString("notify_tone_name", "");
            String uri = prefs.getString("notify_tone", "");
            try {
                org.json.JSONObject object = new org.json.JSONObject();
                object.put("name", name == null ? "" : name);
                object.put("custom", uri != null && !uri.isEmpty());
                return object.toString();
            } catch (Exception error) {
                return "{}";
            }
        }

        /** 把文字保存成文件放进手机的“下载”文件夹（便签、聊天记录导出用）。 */
        @JavascriptInterface
        public boolean saveText(String text, String fileName) {
            if (text == null) return false;
            String name = (fileName == null || fileName.trim().isEmpty()) ? "xingxing-" + System.currentTimeMillis() + ".txt" : fileName.trim();
            try {
                byte[] bytes = text.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    values.put(MediaStore.Downloads.MIME_TYPE, "text/plain");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return false;
                    try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                        if (out == null) return false;
                        out.write(bytes);
                    }
                    return true;
                }
                File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                if (!dir.exists() && !dir.mkdirs()) return false;
                File file = new File(dir, name);
                try (FileOutputStream out = new FileOutputStream(file)) {
                    out.write(bytes);
                }
                sendBroadcast(new Intent(Intent.ACTION_MEDIA_SCANNER_SCAN_FILE, Uri.fromFile(file)));
                return true;
            } catch (Exception error) {
                return false;
            }
        }

        /** 网页每次同步后把游标交给原生，后台轮询从这里接着收，避免漏掉消息/来电也不会重复提醒。 */
        @JavascriptInterface
        public void setCursors(long afterId, long signalAfter) {
            try {
                SharedPreferences.Editor editor = getSharedPreferences(PREFS, MODE_PRIVATE).edit();
                if (afterId > 0) editor.putLong("notify_after", afterId);
                if (signalAfter > 0) editor.putLong("notify_signal", signalAfter);
                editor.putBoolean("notify_align", false);
                editor.apply();
            } catch (Exception ignored) {
            }
        }

        /** 点开后台来电通知后，把缓存的那通来电交给网页弹出接听界面。 */
        @JavascriptInterface
        public String getPendingCall() {
            try {
                String value = getSharedPreferences(PREFS, MODE_PRIVATE).getString("pending_call", "");
                return value == null ? "" : value;
            } catch (Exception error) {
                return "";
            }
        }

        @JavascriptInterface
        public void clearPendingCall() {
            try {
                NotifyService.clearCallAlert(getApplicationContext());
            } catch (Exception ignored) {
            }
        }

        @JavascriptInterface
        public void startIncomingRingtone() {
            try { NotifyService.startRingtone(getApplicationContext()); } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void stopIncomingRingtone() {
            try { NotifyService.stopRingtone(); } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public void switchToLocal() {
            // 好友版没有“回到局域网”这条路，调用也不会切走
            if (BuildConfig.FRIEND_BUILD) return;
            try {
                NotifyService.clearSession(getApplicationContext());
            } catch (Exception ignored) {
            }
            clearCloudUrl();
            runOnUiThread(() -> recreate());
        }
    }

    /** 老系统（安卓 9 及以下）直接写公共 Pictures 目录，再通知相册刷新。 */
    private boolean saveImageToPublicDir(byte[] bytes, String name) {
        try {
            File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "XChat");
            if (!dir.exists() && !dir.mkdirs()) return false;
            File file = new File(dir, name);
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(bytes);
            }
            sendBroadcast(new Intent(Intent.ACTION_MEDIA_SCANNER_SCAN_FILE, Uri.fromFile(file)));
            return true;
        } catch (Exception error) {
            try {
                File dir = new File(getExternalFilesDir(Environment.DIRECTORY_PICTURES), "XChat");
                if (!dir.exists() && !dir.mkdirs()) return false;
                try (FileOutputStream out = new FileOutputStream(new File(dir, name))) {
                    out.write(bytes);
                }
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }
    }

    @Override
    public void onConfigurationChanged(android.content.res.Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // 横竖屏切换后重新取一次 insets（底部安全区、键盘高度都可能变了）
        if (rootBox != null) {
            rootBox.postDelayed(() -> {
                try { rootBox.requestApplyInsets(); } catch (Exception ignored) {}
            }, 80);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            finish();
            return;
        }
        webView.evaluateJavascript(
            "(function(){try{return window.xingxingBack?window.xingxingBack():false;}catch(e){return false;}})()",
            value -> {
                if (!"true".equals(value)) {
                    moveTaskToBack(true);
                }
            }
        );
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (rootBox != null && lastKeyboardHeight != 0 && !isKeyboardShown()) {
            lastKeyboardHeight = 0;
            rootBox.setPadding(0, 0, 0, 0);
            rootBox.requestLayout();
        }
        isForeground = true;
        try {
            NotifyService.dismissAlerts(this);
        } catch (Exception ignored) {
        }
        try {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt("widget_unread", 0).putString("widget_preview", "").apply();
            XingxingWidget.update(this);
        } catch (Exception ignored) {
        }
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
            webView.postDelayed(() -> {
                try {
                    if (webView != null) webView.evaluateJavascript("window.xingxingResumeCall && window.xingxingResumeCall()", null);
                } catch (Exception ignored) {
                }
            }, 450);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (webView != null) {
            webView.postDelayed(() -> {
                try {
                    if (webView != null) webView.evaluateJavascript("window.xingxingResumeCall && window.xingxingResumeCall()", null);
                } catch (Exception ignored) {
                }
            }, 250);
        }
    }

    @Override
    protected void onPause() {
        isForeground = false;
        if (BuildConfig.ADMIN_BUILD) {
            if (webView != null) { webView.onPause(); webView.pauseTimers(); }
            super.onPause();
            return;
        }
        // 退到后台立刻把提醒服务和看护闹钟拉起来，锁屏/熄屏期间也能收到消息和来电
        try {
            String token = getSharedPreferences(PREFS, MODE_PRIVATE).getString("notify_token", "");
            if (token != null && !token.isEmpty()) {
                NotifyService.start(this);
                NotifyService.scheduleWatchdog(this);
                NotifyService.ensureJobScheduled(this);
            }
        } catch (Exception ignored) {
        }
        if (webView != null) {
            webView.onPause();
            webView.pauseTimers();
        }
        super.onPause();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        if (webView != null) webView.saveState(outState);
        super.onSaveInstanceState(outState);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.loadUrl("about:blank");
            webView.stopLoading();
            webView.setWebChromeClient(null);
            webView.setWebViewClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
