package com.frameboost.app;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {

    static final int REQ_OPEN = 200;
    static final int[] FPS = {144, 120, 90, 60};

    private SharedPreferences prefs;
    private Button fpsBtn, lastBtn;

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

        TextView guide = new TextView(this);
        guide.setText(
                "저장된 영상을 재생하면서 중간 프레임을 채워 부드럽게 보여줘요.\n\n"
                + "재생 화면 조작\n"
                + "- 화면을 탭하면 조작 막대가 나타나요.\n"
                + "- '보간 ON/OFF'로 원본과 비교할 수 있어요.\n"
                + "- 파일 관리자에서 영상을 '프레임 부스트로 열기'로 바로 재생할 수도 있어요.\n\n"
                + "DRM으로 보호된 스트리밍(라프텔, 넷플릭스 등)은 재생할 수 없어요.");
        guide.setTextSize(15);
        guide.setPadding(0, pad / 2, 0, pad / 2);
        root.addView(guide);

        root.addView(button("영상 파일 열기", v -> {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType("video/*");
            startActivityForResult(i, REQ_OPEN);
        }));

        lastBtn = button("", v -> {
            String last = prefs.getString("last", null);
            if (last != null) play(Uri.parse(last));
        });
        root.addView(lastBtn);

        fpsBtn = button("", v -> {
            prefs.edit().putInt("fps", (prefs.getInt("fps", 0) + 1) % FPS.length).apply();
            refresh();
        });
        root.addView(fpsBtn);

        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        setContentView(sv);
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
        fpsBtn.setText("최대 출력: " + FPS[prefs.getInt("fps", 0)] + "fps");
        String name = prefs.getString("lastName", null);
        lastBtn.setVisibility(name == null ? View.GONE : View.VISIBLE);
        if (name != null) lastBtn.setText("이어서 보기: " + name);
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != REQ_OPEN || res != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        try {
            getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) { }
        play(uri);
    }

    private void play(Uri uri) {
        Intent i = new Intent(this, PlayerActivity.class)
                .setData(uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivity(i);
        } catch (Exception e) {
            Toast.makeText(this, "영상을 열 수 없어요", Toast.LENGTH_SHORT).show();
        }
    }
}
