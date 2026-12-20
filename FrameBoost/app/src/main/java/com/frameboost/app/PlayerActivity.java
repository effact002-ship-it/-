package com.frameboost.app;

import android.app.Activity;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.view.Gravity;
import android.view.Surface;
import android.view.SurfaceHolder;
import android.view.SurfaceView;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.VideoSize;
import androidx.media3.common.text.CueGroup;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.SubtitleView;

import java.util.Locale;

public class PlayerActivity extends Activity {

    private final Handler main = new Handler(Looper.getMainLooper());
    private SharedPreferences prefs;
    private Uri uri;

    private ExoPlayer player;
    private Renderer renderer;
    private Surface inputSurface;
    private int videoW, videoH;

    private SurfaceView surfaceView;
    private SubtitleView subtitles;
    private LinearLayout controls;
    private Button playBtn, interpBtn;
    private SeekBar seek;
    private TextView timeText, statsText;
    private boolean seeking = false;
    private boolean interpOn = true;
    private int lastSrc, lastOut;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        uri = getIntent().getData();
        if (uri == null) {
            finish();
            return;
        }
        prefs = getSharedPreferences("cfg", MODE_PRIVATE);
        saveLast();

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        buildUi();
        hideSystemBars();

        player = new ExoPlayer.Builder(this).build();
        // 내장 자막: 한국어 우선, 언어 표시가 없는 자막도 선택
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                .setPreferredTextLanguage("ko")
                .setSelectUndeterminedTextLanguage(true)
                .build());
        player.addListener(new Player.Listener() {
            @Override
            public void onVideoSizeChanged(VideoSize vs) {
                if (vs.width > 0 && vs.height > 0) {
                    videoW = vs.width;
                    videoH = vs.height;
                    if (renderer != null) renderer.setVideoSize(videoW, videoH);
                }
            }

            @Override
            public void onCues(CueGroup cueGroup) {
                subtitles.setCues(cueGroup.cues);
            }

            @Override
            public void onIsPlayingChanged(boolean playing) {
                playBtn.setText(playing ? "일시정지" : "재생");
            }

            @Override
            public void onPlayerError(PlaybackException e) {
                Toast.makeText(PlayerActivity.this, "재생 오류: " + e.getErrorCodeName(), Toast.LENGTH_LONG).show();
            }
        });
        player.setMediaItem(MediaItem.fromUri(uri));
        long pos = prefs.getLong("pos:" + uri, 0);
        if (pos > 0) player.seekTo(pos);
        player.prepare();
        player.setPlayWhenReady(true);

        main.post(ticker);
        showControls();
    }

    // ------------------------------------------------------------------ 화면 구성

    private void buildUi() {
        float d = getResources().getDisplayMetrics().density;
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        surfaceView = new SurfaceView(this);
        surfaceView.getHolder().addCallback(surfaceCallback);
        surfaceView.setOnClickListener(v -> {
            if (controls.getVisibility() == View.VISIBLE) controls.setVisibility(View.GONE);
            else showControls();
        });
        root.addView(surfaceView, new FrameLayout.LayoutParams(-1, -1));

        subtitles = new SubtitleView(this);
        subtitles.setUserDefaultStyle();
        subtitles.setUserDefaultTextSize();
        root.addView(subtitles, new FrameLayout.LayoutParams(-1, -1));

        controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.HORIZONTAL);
        controls.setGravity(Gravity.CENTER_VERTICAL);
        int p = (int) (12 * d);
        controls.setPadding(p, p / 2, p, p / 2);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xB0000000);
        controls.setBackground(bg);

        playBtn = smallButton("일시정지", v -> {
            if (player.isPlaying()) player.pause();
            else player.play();
            showControls();
        });
        controls.addView(playBtn);

        seek = new SeekBar(this);
        seek.setMax(1000);
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(SeekBar s, int prog, boolean user) {
                if (user) updateTime(prog * player.getDuration() / 1000);
            }
            @Override public void onStartTrackingTouch(SeekBar s) { seeking = true; main.removeCallbacks(autoHide); }
            @Override public void onStopTrackingTouch(SeekBar s) {
                seeking = false;
                long dur = player.getDuration();
                if (dur > 0) player.seekTo(s.getProgress() * dur / 1000);
                showControls();
            }
        });
        controls.addView(seek, new LinearLayout.LayoutParams(0, -2, 1f));

        timeText = new TextView(this);
        timeText.setTextColor(Color.WHITE);
        timeText.setPadding(p, 0, p, 0);
        controls.addView(timeText);

        interpBtn = smallButton("보간 ON", v -> {
            interpOn = !interpOn;
            if (renderer != null) renderer.interpolate = interpOn;
            interpBtn.setText(interpOn ? "보간 ON" : "보간 OFF");
            showControls();
        });
        controls.addView(interpBtn);

        statsText = new TextView(this);
        statsText.setTextColor(Color.WHITE);
        statsText.setPadding(p, 0, 0, 0);
        controls.addView(statsText);

        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM);
        root.addView(controls, clp);
        setContentView(root);
    }

    private Button smallButton(String text, View.OnClickListener l) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        b.setOnClickListener(l);
        return b;
    }

    private void hideSystemBars() {
        WindowInsetsController c = getWindow().getInsetsController();
        if (c != null) {
            c.hide(WindowInsets.Type.systemBars());
            c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        }
    }

    private final Runnable autoHide = () -> controls.setVisibility(View.GONE);

    private void showControls() {
        controls.setVisibility(View.VISIBLE);
        main.removeCallbacks(autoHide);
        main.postDelayed(autoHide, 3500);
    }

    private final Runnable ticker = new Runnable() {
        @Override
        public void run() {
            if (player != null && !seeking) {
                long dur = player.getDuration();
                long pos = player.getCurrentPosition();
                if (dur > 0) seek.setProgress((int) (pos * 1000 / dur));
                updateTime(pos);
            }
            main.postDelayed(this, 500);
        }
    };

    private void updateTime(long pos) {
        long dur = Math.max(0, player.getDuration());
        timeText.setText(fmt(pos) + " / " + fmt(dur));
    }

    private static String fmt(long ms) {
        long s = ms / 1000;
        return s >= 3600
                ? String.format(Locale.US, "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60)
                : String.format(Locale.US, "%d:%02d", s / 60, s % 60);
    }

    // ------------------------------------------------------------------ 렌더러 연결

    private final SurfaceHolder.Callback surfaceCallback = new SurfaceHolder.Callback() {
        @Override public void surfaceCreated(SurfaceHolder h) { }

        @Override
        public void surfaceChanged(SurfaceHolder h, int format, int w, int hh) {
            if (renderer == null) {
                int fps = MainActivity.FPS[prefs.getInt("fps", 0)];
                renderer = new Renderer(h.getSurface(), w, hh, fps, rendererListener);
                renderer.interpolate = interpOn;
                renderer.start();
            } else {
                renderer.resize(w, hh);
            }
        }

        @Override
        public void surfaceDestroyed(SurfaceHolder h) {
            if (player != null) player.clearVideoSurface();
            inputSurface = null;
            if (renderer != null) {
                renderer.release();
                renderer = null;
            }
        }
    };

    private final Renderer.Listener rendererListener = new Renderer.Listener() {
        @Override
        public void onInputSurface(Surface s) {
            inputSurface = s;
            if (renderer != null && videoW > 0) renderer.setVideoSize(videoW, videoH);
            if (player != null) player.setVideoSurface(s);
        }

        @Override
        public void onStats(int srcFps, int outFps) {
            lastSrc = srcFps;
            lastOut = outFps;
            statsText.setText("원본 " + lastSrc + " / 출력 " + lastOut + "fps");
        }

        @Override
        public void onError(String msg) {
            Toast.makeText(PlayerActivity.this, "화면 처리 오류: " + msg, Toast.LENGTH_LONG).show();
        }
    };

    // ------------------------------------------------------------------ 생명주기

    private void saveLast() {
        String name = uri.getLastPathSegment();
        try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) name = c.getString(0);
        } catch (Exception ignored) { }
        prefs.edit().putString("last", uri.toString()).putString("lastName", name).apply();
    }

    @Override
    protected void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (player != null) {
            player.pause();
            prefs.edit().putLong("pos:" + uri, player.getCurrentPosition()).apply();
        }
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (player != null) {
            player.release();
            player = null;
        }
        if (renderer != null) {
            renderer.release();
            renderer = null;
        }
        super.onDestroy();
    }
}
