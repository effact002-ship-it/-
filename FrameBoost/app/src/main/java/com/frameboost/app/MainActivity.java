package com.frameboost.app;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {

    static final int REQ_CAPTURE = 100;
    static final float[] SCALES = {1.0f, 0.75f, 0.67f, 0.5f};
    static final int[] FPS = {144, 120, 90, 60};

    private SharedPreferences prefs;
    private TextView status;
    private Button scaleBtn, fpsBtn;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("cfg", MODE_PRIVATE);

        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("프레임 부스트");
        title.setTextSize(24);
        root.addView(title);

        status = new TextView(this);
        status.setTextSize(16);
        status.setPadding(0, pad / 2, 0, pad / 2);
        root.addView(status);

        TextView guide = new TextView(this);
        guide.setText(
                "사용 방법\n"
                + "1. 접근성 서비스에서 '프레임 부스트'를 켜요.\n"
                + "2. 보고 싶은 앱을 가로 전체화면으로 준비해요.\n"
                + "3. 시작을 누르고, 캡처 창에서 '앱 하나'(단일 앱)를 고른 뒤 그 앱을 선택해요.\n"
                + "   전체 화면을 고르면 보간 화면이 다시 캡처되어 화면이 깨져요.\n"
                + "4. 왼쪽 위 작은 표시를 누르면 보간 ON/OFF, 길게 누르면 종료돼요.\n\n"
                + "DRM으로 보호된 영상(라프텔, 넷플릭스 등)은 캡처가 막혀 검은 화면이 돼요.");
        guide.setTextSize(14);
        root.addView(guide);

        root.addView(button("접근성 서비스 설정 열기",
                v -> startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))));

        scaleBtn = button("", v -> {
            prefs.edit().putInt("scale", (prefs.getInt("scale", 2) + 1) % SCALES.length).apply();
            refresh();
        });
        root.addView(scaleBtn);

        fpsBtn = button("", v -> {
            prefs.edit().putInt("fps", (prefs.getInt("fps", 0) + 1) % FPS.length).apply();
            refresh();
        });
        root.addView(fpsBtn);

        root.addView(button("시작", v -> startCapture()));
        root.addView(button("중지", v -> CaptureService.requestStop(this)));

        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        setContentView(sv);

        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    private Button button(String text, View.OnClickListener l) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setOnClickListener(l);
        return btn;
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    private void refresh() {
        status.setText(OverlayService.instance != null
                ? "접근성 서비스: 연결됨"
                : "접근성 서비스: 꺼짐 (먼저 켜 주세요)");
        scaleBtn.setText("캡처 해상도: " + Math.round(SCALES[prefs.getInt("scale", 2)] * 100) + "% (낮을수록 가벼움)");
        fpsBtn.setText("최대 출력: " + FPS[prefs.getInt("fps", 0)] + "fps");
    }

    private void startCapture() {
        if (OverlayService.instance == null) {
            Toast.makeText(this, "접근성 서비스를 먼저 켜 주세요", Toast.LENGTH_LONG).show();
            startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
            return;
        }
        MediaProjectionManager mpm = getSystemService(MediaProjectionManager.class);
        startActivityForResult(mpm.createScreenCaptureIntent(), REQ_CAPTURE);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_CAPTURE) return;
        if (res != RESULT_OK || data == null) {
            Toast.makeText(this, "캡처 권한이 거부됐어요", Toast.LENGTH_SHORT).show();
            return;
        }
        Intent i = new Intent(this, CaptureService.class)
                .putExtra("code", res)
                .putExtra("data", data)
                .putExtra("scale", SCALES[prefs.getInt("scale", 2)])
                .putExtra("fps", FPS[prefs.getInt("fps", 0)]);
        startForegroundService(i);
        moveTaskToBack(true);
    }
}
