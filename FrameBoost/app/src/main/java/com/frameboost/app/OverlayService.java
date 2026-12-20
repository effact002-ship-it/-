package com.frameboost.app;

import android.accessibilityservice.AccessibilityService;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.media.projection.MediaProjection;
import android.view.Gravity;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.widget.TextView;
import android.widget.Toast;

/**
 * 접근성 오버레이 창은 '신뢰된 창'이라 화면 전체를 덮어도 터치가 아래 앱으로 그대로 전달된다.
 * (일반 오버레이 권한 창은 Android 12부터 불투명하게 덮으면 터치가 막힘)
 */
public class OverlayService extends AccessibilityService {

    static OverlayService instance;

    private WindowManager wm;
    private SurfaceView surfaceView;
    private TextView bubble;
    private Renderer renderer;
    private boolean closing = false;
    private int lastSrc, lastOut;
    private boolean skipOk = false;

    /**
     * 오버레이 레이어를 화면 캡처(가상 디스플레이)에서 제외한다.
     * 숨겨진 시스템 API라 기기/버전에 따라 막혀 있을 수 있어, 실패하면 false.
     */
    private static boolean trySkipCapture(SurfaceView sv) {
        try {
            android.view.SurfaceControl sc = sv.getSurfaceControl();
            android.view.SurfaceControl.Transaction tx = new android.view.SurfaceControl.Transaction();
            java.lang.reflect.Method m = android.view.SurfaceControl.Transaction.class
                    .getMethod("setSkipScreenshot", android.view.SurfaceControl.class, boolean.class);
            m.invoke(tx, sc, true);
            tx.apply();
            return true;
        } catch (Throwable e) {
            android.util.Log.w("FrameBoost", "setSkipScreenshot unavailable", e);
            return false;
        }
    }

    @Override
    protected void onServiceConnected() {
        instance = this;
        wm = getSystemService(WindowManager.class);
    }

    @Override
    public boolean onUnbind(Intent intent) {
        stopOverlay();
        instance = null;
        return super.onUnbind(intent);
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) { }

    @Override
    public void onInterrupt() { }

    void startOverlay(MediaProjection mp, float scale, int maxFps) {
        stopOverlay();
        closing = false;

        Rect bounds = wm.getMaximumWindowMetrics().getBounds();
        int W = bounds.width(), H = bounds.height();
        int capW = Math.max(2, Math.round(W * scale) & ~1);
        int capH = Math.max(2, Math.round(H * scale) & ~1);
        int dpi = getResources().getDisplayMetrics().densityDpi;

        surfaceView = new SurfaceView(this);
        surfaceView.setZOrderOnTop(true);
        surfaceView.getHolder().setFormat(PixelFormat.RGBA_8888);
        surfaceView.getHolder().addCallback(new SurfaceHolder.Callback() {
            @Override
            public void surfaceCreated(SurfaceHolder h) {
                skipOk = trySkipCapture(surfaceView);
                if (!skipOk) {
                    Toast.makeText(OverlayService.this,
                            "이 기기에서는 보간 화면을 캡처에서 뺄 수 없어요. 켜면 화면이 멈출 수 있어요.",
                            Toast.LENGTH_LONG).show();
                }
            }

            @Override
            public void surfaceChanged(SurfaceHolder h, int format, int w, int hh) {
                if (renderer == null) {
                    renderer = new Renderer(h.getSurface(), w, hh, mp, capW, capH, dpi, maxFps, listener);
                    renderer.start();
                } else {
                    renderer.resize(w, hh);
                }
            }

            @Override
            public void surfaceDestroyed(SurfaceHolder h) {
                if (renderer != null) {
                    renderer.release();
                    renderer = null;
                }
                // 가상 디스플레이는 한 번만 만들 수 있으므로 표면이 사라지면 전체 종료
                if (!closing) CaptureService.requestStop(OverlayService.this);
            }
        });

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                W, H,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                        | WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
                        | WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP | Gravity.LEFT;
        lp.x = 0;
        lp.y = 0;
        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS;
        lp.setFitInsetsTypes(0);
        wm.addView(surfaceView, lp);

        bubble = new TextView(this);
        bubble.setTextColor(Color.WHITE);
        bubble.setTextSize(12);
        int p = (int) (8 * getResources().getDisplayMetrics().density);
        bubble.setPadding(p, p / 2, p, p / 2);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0x99000000);
        bg.setCornerRadius(p);
        bubble.setBackground(bg);
        bubble.setText("눌러서 보간 시작");
        bubble.setOnClickListener(v -> {
            if (renderer != null) {
                renderer.active = !renderer.active;
                updateBubble();
            }
        });
        bubble.setOnLongClickListener(v -> {
            CaptureService.requestStop(this);
            return true;
        });
        WindowManager.LayoutParams blp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
                PixelFormat.TRANSLUCENT);
        blp.gravity = Gravity.TOP | Gravity.LEFT;
        blp.x = p * 2;
        blp.y = p * 6;
        wm.addView(bubble, blp);
    }

    private final Renderer.Listener listener = new Renderer.Listener() {
        @Override
        public void onStats(int srcFps, int outFps) {
            lastSrc = srcFps;
            lastOut = outFps;
            updateBubble();
        }

        @Override
        public void onBlackCapture() {
            Toast.makeText(OverlayService.this,
                    "캡처 화면이 검게 나와요. DRM으로 보호된 영상이면 보간할 수 없어요.",
                    Toast.LENGTH_LONG).show();
        }

        @Override
        public void onError(String msg) {
            Toast.makeText(OverlayService.this, "오류: " + msg, Toast.LENGTH_LONG).show();
            CaptureService.requestStop(OverlayService.this);
        }
    };

    private void updateBubble() {
        if (bubble == null || renderer == null) return;
        bubble.setText((renderer.active ? "보간 ON" : "보간 OFF (눌러서 시작)")
                + "  원본 " + lastSrc + " / 출력 " + lastOut + "fps"
                + (skipOk ? "" : "  [캡처 제외 실패]"));
    }

    void stopOverlay() {
        closing = true;
        if (bubble != null) {
            try { wm.removeViewImmediate(bubble); } catch (Exception ignored) { }
            bubble = null;
        }
        if (surfaceView != null) {
            try { wm.removeViewImmediate(surfaceView); } catch (Exception ignored) { }
            surfaceView = null;
        }
        if (renderer != null) {
            renderer.release();
            renderer = null;
        }
    }
}
