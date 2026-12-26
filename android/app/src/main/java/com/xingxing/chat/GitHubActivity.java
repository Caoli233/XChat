package com.xingxing.chat;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import java.io.ByteArrayInputStream;

/**
 * 内置 GitHub 浏览器：管理端点「GitHub」直接打开，不走外部浏览器。
 * - 三条线路：官方直连 / kkgithub 镜像 / bgithub 镜像
 * - 资源加速：raw、codeload、releases 下载自动改走 ghfast 加速节点，头像等保持原站
 * - 系统开了 VPN/Clash 这类全局代理时，WebView 自动跟随，不用额外设置
 */
public class GitHubActivity extends Activity {
    private static final String PREFS = "github_web";
    private static final String PREF_LINE = "line";

    private static final String[] LINE_NAMES = {"XChat 加速站（全功能，推荐）", "官方直连 github.com", "镜像 kkgithub.com", "镜像 bgithub.xyz"};
    private static final String[] LINE_HOSTS = {"https://github.com"};

    private WebView webView;
    private EditText address;
    private ProgressBar progress;
    private int line = 0;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        line = prefs.getInt(PREF_LINE, 0);
        if (line < 0 || line >= LINE_HOSTS.length) line = 0;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0d0d10"));

        // ---- 顶部工具栏 ----
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(6), dp(8), dp(6), dp(6));
        bar.setBackgroundColor(Color.parseColor("#16161a"));

        Button back = smallButton("‹");
        back.setOnClickListener(v -> finish());
        bar.addView(back);

        address = new EditText(this);
        address.setSingleLine(true);
        address.setTextSize(12.5f);
        address.setTextColor(Color.parseColor("#e8e8ee"));
        address.setHintTextColor(Color.parseColor("#6f6f7a"));
        address.setHint("github.com");
        address.setBackgroundColor(Color.parseColor("#22222a"));
        address.setPadding(dp(10), dp(7), dp(10), dp(7));
        LinearLayout.LayoutParams addrLp = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        addrLp.setMargins(dp(6), 0, dp(6), 0);
        bar.addView(address, addrLp);
        address.setOnEditorActionListener((v, actionId, event) -> {
            openSmart(address.getText().toString().trim());
            return true;
        });

        Button lineBtn = smallButton("线路");
        lineBtn.setOnClickListener(v -> chooseLine());
        bar.addView(lineBtn);

        Button go = smallButton("前往");
        go.setOnClickListener(v -> openSmart(address.getText().toString().trim()));
        bar.addView(go);

        Button reload = smallButton("⟳");
        reload.setOnClickListener(v -> {
            if (webView != null) webView.reload();
        });
        bar.addView(reload);

        Button menu = smallButton("⋯");
        menu.setOnClickListener(v -> showMenu());
        bar.addView(menu);
        root.addView(bar);

        // ---- 进度条 ----
        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        progress.setVisibility(View.GONE);
        root.addView(progress, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2)));

        // ---- WebView ----
        FrameLayout box = new FrameLayout(this);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0d0d10"));
        box.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        root.addView(box, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setSupportZoom(true);
        settings.setTextZoom(100);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
                progress.setProgress(newProgress);
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                setTitle(title == null ? "GitHub" : title);
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(url);
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String url = request.getUrl() == null ? "" : request.getUrl().toString();
                String rewritten = accelerate(url);
                if (!rewritten.equals(url)) {
                    try {
                        java.net.HttpURLConnection conn = (java.net.HttpURLConnection) new java.net.URL(rewritten).openConnection();
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(30000);
                        conn.setInstanceFollowRedirects(true);
                        String ct = conn.getContentType();
                        String enc = conn.getContentEncoding();
                        java.io.InputStream in = conn.getInputStream();
                        WebResourceResponse response = new WebResourceResponse(
                                ct == null ? "application/octet-stream" : ct,
                                enc == null ? "utf-8" : enc, in);
                        return response;
                    } catch (Exception ignored) {
                        return new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
                    }
                }
                return super.shouldInterceptRequest(view, request);
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            try {
                android.app.DownloadManager.Request req = new android.app.DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType);
                req.addRequestHeader("User-Agent", userAgent == null ? "Mozilla/5.0 (Linux; Android) Chrome/120 Mobile" : userAgent);
                String cookie = CookieManager.getInstance().getCookie(url);
                if (cookie != null && !cookie.isEmpty()) req.addRequestHeader("Cookie", cookie);
                String name = android.webkit.URLUtil.guessFileName(url, contentDisposition, mimeType);
                req.setTitle(name);
                req.setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(android.os.Environment.DIRECTORY_DOWNLOADS, name);
                android.app.DownloadManager dm = (android.app.DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                if (dm != null) dm.enqueue(req);
                android.widget.Toast.makeText(this, "开始下载：" + name, android.widget.Toast.LENGTH_SHORT).show();
            } catch (Exception e) {
                android.widget.Toast.makeText(this, "下载失败，请切官方线路重试", android.widget.Toast.LENGTH_SHORT).show();
            }
        });

        String start = getIntent() == null ? null : getIntent().getStringExtra("url");
        String begin = start == null || start.isEmpty() ? LINE_HOSTS[line] + "/" : start;
        address.setText(pretty(begin));
        webView.loadUrl(begin);
    }

    private boolean handleUrl(String url) {
        if (url == null) return true;
        Uri uri = Uri.parse(url);
        String host = uri.getHost() == null ? "" : uri.getHost();
        if (host.endsWith("github.com") || host.endsWith("githubusercontent.com")
                || host.endsWith("githubassets.com") || host.endsWith("github.io")
                || host.endsWith("kkgithub.com") || host.endsWith("bgithub.xyz")
                || host.endsWith("ghfast.top") || host.endsWith("pages.dev")) {
            address.setText(pretty(url));
            webView.loadUrl(url);
            return true;
        }
        try {
            startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, uri));
        } catch (Exception ignored) {
        }
        return true;
    }

    /** raw / codeload / release 走加速节点，其余原样。 */
    private String accelerate(String url) {
        if (url == null || url.isEmpty()) return url == null ? "" : url;
        // 加速站自己已经代好理了，别再叠一层
        if (url.indexOf("/gh/") >= 0) return url;
        if (url.startsWith("https://ghfast.top/")) return url;
        if (url.startsWith("https://raw.githubusercontent.com/")
                || url.startsWith("https://codeload.github.com/")
                || url.startsWith("https://gist.githubusercontent.com/")
                || url.startsWith("https://objects.githubusercontent.com/")) {
            return "https://ghfast.top/" + url;
        }
        if (url.startsWith("https://github.com/") && url.contains("/releases/download/")) {
            return "https://ghfast.top/" + url;
        }
        if (url.startsWith("https://github.com/") && url.contains("/archive/")) {
            return "https://ghfast.top/" + url;
        }
        return url;
    }

    /** 地址栏里只显示 github 路径，不显示 /gh/github.com 前缀。 */
    private String pretty(String url) {
        if (url == null) return "";
        String base = LINE_HOSTS[0];
        if (url.startsWith(base)) {
            String rest = url.substring(base.length());
            return (rest.isEmpty() || rest.equals("/")) ? "github.com" : "github.com" + rest;
        }
        return url;
    }

    private void showMenu() {
        String[] items = {"在浏览器打开", "复制当前链接", "回到 GitHub 首页", "清除 GitHub 登录状态", "切换线路"};
        new AlertDialog.Builder(this)
                .setTitle("GitHub")
                .setItems(items, (d, which) -> {
                    String cur = webView.getUrl();
                    if (which == 0) {
                        try {
                            startActivity(new android.content.Intent(android.content.Intent.ACTION_VIEW, Uri.parse(cur)));
                        } catch (Exception ignored) {
                        }
                    } else if (which == 1) {
                        android.content.ClipboardManager cm = (android.content.ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                        if (cm != null && cur != null) {
                            cm.setPrimaryClip(android.content.ClipData.newPlainText("github", pretty(cur)));
                            android.widget.Toast.makeText(this, "链接已复制", android.widget.Toast.LENGTH_SHORT).show();
                        }
                    } else if (which == 2) {
                        webView.loadUrl(LINE_HOSTS[line] + "/");
                    } else if (which == 3) {
                        CookieManager.getInstance().removeAllCookies(null);
                        CookieManager.getInstance().flush();
                        webView.clearCache(true);
                        android.webkit.WebStorage.getInstance().deleteAllData();
                        webView.loadUrl(LINE_HOSTS[line] + "/");
                        android.widget.Toast.makeText(this, "已清除登录状态", android.widget.Toast.LENGTH_SHORT).show();
                    } else {
                        chooseLine();
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void openSmart(String input) {
        if (input == null) return;
        String text = input.trim();
        if (text.isEmpty()) {
            webView.loadUrl(LINE_HOSTS[line]);
            return;
        }
        if (text.startsWith("http://") || text.startsWith("https://")) {
            webView.loadUrl(text);
            return;
        }
        String lower = text.toLowerCase();
        if (lower.equals("github.com") || lower.equals("www.github.com")) {
            webView.loadUrl(LINE_HOSTS[line] + "/");
            return;
        }
        if (lower.startsWith("github.com/") || lower.startsWith("www.github.com/")) {
            String path = text.substring(text.indexOf('/'));
            webView.loadUrl(LINE_HOSTS[line] + path);
            return;
        }
        webView.loadUrl(LINE_HOSTS[line] + "/search?q=" + Uri.encode(text) + "&type=repositories");
    }

    private void chooseLine() {
        new AlertDialog.Builder(this)
                .setTitle("GitHub 线路")
                .setSingleChoiceItems(LINE_NAMES, line, (dialog, which) -> {
                    line = which;
                    getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt(PREF_LINE, line).apply();
                    webView.loadUrl(LINE_HOSTS[line]);
                    dialog.dismiss();
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private Button smallButton(String text) {
        Button button = new Button(this);
        button.setText(text);
        button.setTextSize(12.5f);
        button.setTextColor(Color.parseColor("#e8e8ee"));
        button.setAllCaps(false);
        button.setBackgroundColor(Color.parseColor("#22222a"));
        button.setPadding(dp(10), dp(6), dp(10), dp(6));
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        return button;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        try {
            if (webView != null) {
                webView.stopLoading();
                webView.loadUrl("about:blank");
                webView.destroy();
            }
        } catch (Exception ignored) {
        }
        super.onDestroy();
    }
}
