package com.frameboost.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.Display;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Collections;

/** 브라우저 화면. 웹 동영상에서 '보간'을 누르면 보간 화면으로 전체화면 재생한다. */
public class MainActivity extends Activity {

    static final int REQ_OPEN = 200;
    static final int[] FPS = {144, 120, 90, 60};
    private static final String HOME = "https://www.google.com";

    private SharedPreferences prefs;
    private WebView web;
    private EditText urlBox;
    private LinearLayout bar;
    private ProgressBar progress;
    private String script = "";
    private boolean fbOn = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("cfg", MODE_PRIVATE);
        script = readAsset("rife_gl.js") + "\n;\n" + readAsset("frameboost.js");
        float d = getResources().getDisplayMetrics().density;

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.BLACK);

        bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(0xFF202124);
        int p = (int) (6 * d);
        bar.setPadding(p, p, p, p);

        urlBox = new EditText(this);
        urlBox.setSingleLine(true);
        urlBox.setTextColor(Color.WHITE);
        urlBox.setHintTextColor(0xFF999999);
        urlBox.setHint("주소 또는 검색어");
        urlBox.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        urlBox.setImeOptions(EditorInfo.IME_ACTION_GO);
        urlBox.setSelectAllOnFocus(true);
        urlBox.setOnEditorActionListener((v, actionId, ev) -> {
            if (actionId == EditorInfo.IME_ACTION_GO
                    || (ev != null && ev.getKeyCode() == KeyEvent.KEYCODE_ENTER)) {
                go();
                return true;
            }
            return false;
        });
        bar.addView(urlBox, new LinearLayout.LayoutParams(0, -2, 1f));
        bar.addView(button("이동", v -> go()));
        bar.addView(button("보간", v -> runFb("__FB.toggle()")));
        bar.addView(button("파일", v -> openFile()));
        root.addView(bar);

        progress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progress.setMax(100);
        root.addView(progress, new LinearLayout.LayoutParams(-1, (int) (3 * d)));

        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        web.addJavascriptInterface(new Bridge(), "FBAndroid");
        // 페이지 안에 삽입된 다른 사이트 플레이어(iframe)에도 스크립트를 넣는다
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            try {
                WebViewCompat.addDocumentStartJavaScript(web, script, Collections.singleton("*"));
            } catch (Exception ignored) { }
        }
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                String scheme = req.getUrl().getScheme();
                // 앱 실행 링크(intent:// 등)는 무시하고 웹 안에서만 이동
                return !("http".equals(scheme) || "https".equals(scheme));
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!urlBox.hasFocus()) urlBox.setText(url);
                prefs.edit().putString("url", url).apply();
                view.evaluateJavascript(script, null);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progress.setProgress(newProgress);
                progress.setVisibility(newProgress >= 100 || fbOn ? View.GONE : View.VISIBLE);
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                // 사이트의 전체화면 버튼 -> 보간 전체화면으로 대체
                callback.onCustomViewHidden();
                runFb("__FB.start()");
            }
        });
        root.addView(web, new LinearLayout.LayoutParams(-1, 0, 1f));

        setContentView(root);
        preferHighRefreshRate();

        Uri data = getIntent().getData();
        web.loadUrl(data != null ? data.toString() : prefs.getString("url", HOME));
    }

    private Button button(String text, View.OnClickListener l) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setOnClickListener(l);
        return btn;
    }

    private void go() {
        String t = urlBox.getText().toString().trim();
        if (t.isEmpty()) return;
        String url;
        if (t.startsWith("http://") || t.startsWith("https://")) url = t;
        else if (t.contains(".") && !t.contains(" ")) url = "https://" + t;
        else url = "https://www.google.com/search?q=" + URLEncoder.encode(t, StandardCharsets.UTF_8);
        web.loadUrl(url);
        urlBox.clearFocus();
        web.requestFocus();
        InputMethodManager imm = getSystemService(InputMethodManager.class);
        if (imm != null) imm.hideSoftInputFromWindow(urlBox.getWindowToken(), 0);
    }

    private void runFb(String cmd) {
        web.evaluateJavascript(script + "\n;" + cmd + ";", null);
    }

    private void openFile() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("video/*");
        startActivityForResult(i, REQ_OPEN);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_OPEN || res != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        try {
            getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) { }
        startActivity(new Intent(this, PlayerActivity.class)
                .setData(uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
    }

    /** 보간 모드 진입/종료 시 화면 상태 전환 (스크립트에서 호출) */
    private class Bridge {
        @JavascriptInterface
        public void onMode(boolean on) {
            runOnUiThread(() -> setFbMode(on));
        }

        @JavascriptInterface
        public String getPref(String key) {
            return prefs.getString("js:" + key, "");
        }

        @JavascriptInterface
        public void setPref(String key, String value) {
            prefs.edit().putString("js:" + key, value).apply();
        }

        @JavascriptInterface
        public void setRefresh(int fps) {
            runOnUiThread(() -> applyRefreshRate(fps));
        }

        /** 신경망 구조(json) */
        @JavascriptInterface
        public String nnMeta() {
            return readAsset("rife416l.json");
        }

        /** 신경망 가중치(5MB)를 1MB씩 base64로 */
        @JavascriptInterface
        public int nnParts() {
            byte[] w = weights();
            return w == null ? 0 : (w.length + NN_PART - 1) / NN_PART;
        }

        @JavascriptInterface
        public String nnPart(int i) {
            byte[] w = weights();
            if (w == null) return "";
            int from = i * NN_PART, len = Math.max(0, Math.min(NN_PART, w.length - from));
            return android.util.Base64.encodeToString(w, from, len, android.util.Base64.NO_WRAP);
        }

        /** 기기 화면 주사율(앱이 요청한 화면 모드 기준) */
        @JavascriptInterface
        public float getHz() {
            return pickedHz;
        }

        /** 기기 화면이 지금 실제로 도는 주사율(진단용) */
        @JavascriptInterface
        public float getCurHz() {
            try {
                Display d = getDisplay();
                return d == null ? 0f : d.getRefreshRate();
            } catch (Exception e) {
                return 0f;
            }
        }

        @JavascriptInterface
        public void toast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_LONG).show());
        }
    }

    /**
     * 안드로이드 15(One UI 7)부터는 화면 요소마다 원하는 주사율을 내고 시스템이 그중에서 고른다.
     * 앱 브라우저(WebView)는 보통(60Hz)으로 요청하는 경우가 있어, 높은 주사율을 직접 요청하고
     * 창의 전력 절약용 자동 낮춤을 끈다. (컴파일 버전 34라 리플렉션으로 호출, 없는 기기는 무시)
     */
    private void forceHighFrameRate(float hz) {
        try {
            java.lang.reflect.Method m = android.view.View.class.getMethod("setRequestedFrameRate", float.class);
            m.invoke(web, hz);
            m.invoke(getWindow().getDecorView(), hz);
        } catch (Throwable ignored) { }
        try {
            java.lang.reflect.Method m = android.view.Window.class.getMethod("setFrameRatePowerSavingsBalanced", boolean.class);
            m.invoke(getWindow(), false);
        } catch (Throwable ignored) { }
    }

    private void setFbMode(boolean on) {
        fbOn = on;
        bar.setVisibility(on ? View.GONE : View.VISIBLE);
        progress.setVisibility(View.GONE);
        WindowInsetsController c = getWindow().getInsetsController();
        if (c != null) {
            if (on) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else {
                c.show(WindowInsets.Type.systemBars());
            }
        }
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
    }

    /** 저장된 목표 fps(기본 120)에 맞는 화면 주사율을 요청 */
    private void preferHighRefreshRate() {
        int fps = 120;
        try { fps = Integer.parseInt(prefs.getString("js:target", "120")); } catch (Exception ignored) { }
        applyRefreshRate(fps);
    }

    /** 같은 해상도의 화면 모드 중 목표 이상이면서 가장 가까운 주사율(없으면 가장 높은 것)을 고른다. */
    private void applyRefreshRate(int fps) {
        try {
            Display display = getDisplay();
            if (display == null) return;
            Display.Mode cur = display.getMode();
            Display.Mode atLeast = null, highest = cur;
            for (Display.Mode m : display.getSupportedModes()) {
                if (m.getPhysicalWidth() != cur.getPhysicalWidth() || m.getPhysicalHeight() != cur.getPhysicalHeight()) continue;
                if (m.getRefreshRate() > highest.getRefreshRate()) highest = m;
                if (m.getRefreshRate() >= fps - 0.5f
                        && (atLeast == null || m.getRefreshRate() < atLeast.getRefreshRate())) atLeast = m;
            }
            Display.Mode pick = atLeast != null ? atLeast : highest;
            pickedHz = pick.getRefreshRate();
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.preferredDisplayModeId = pick.getModeId();
            lp.preferredRefreshRate = pick.getRefreshRate();
            getWindow().setAttributes(lp);
            forceHighFrameRate(pick.getRefreshRate());
        } catch (Exception ignored) { }
    }

    private volatile float pickedHz = 0f;
    private static final int NN_PART = 1 << 20;
    private byte[] nnWeights;

    private synchronized byte[] weights() {
        if (nnWeights != null) return nnWeights;
        try (InputStream in = getAssets().open("rife416l.bin")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            nnWeights = out.toByteArray();
        } catch (Exception e) {
            nnWeights = null;
        }
        return nnWeights;
    }

    private String readAsset(String name) {
        try (InputStream in = getAssets().open(name)) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return out.toString("UTF-8");
        } catch (Exception e) {
            return "";
        }
    }

    @Override
    public void onBackPressed() {
        if (fbOn) runFb("__FB.stop()");
        else if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onPause() {
        super.onPause();
        web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
    }

    @Override
    protected void onDestroy() {
        web.destroy();
        super.onDestroy();
    }
}
