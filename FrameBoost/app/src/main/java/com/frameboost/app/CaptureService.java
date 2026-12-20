package com.frameboost.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.widget.Toast;

/** MediaProjection(화면 캡처) 권한을 쥐고 있는 포그라운드 서비스. */
public class CaptureService extends Service {

    private static final String CH = "frameboost";
    private final Handler main = new Handler(Looper.getMainLooper());
    private MediaProjection projection;
    private boolean stopping = false;

    public static void requestStop(Context ctx) {
        ctx.startService(new Intent(ctx, CaptureService.class).setAction("stop"));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || "stop".equals(intent.getAction())) {
            stopAll();
            return START_NOT_STICKY;
        }

        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CH, "프레임 부스트", NotificationManager.IMPORTANCE_LOW));
        PendingIntent stopPi = PendingIntent.getService(this, 1,
                new Intent(this, CaptureService.class).setAction("stop"),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        Notification n = new Notification.Builder(this, CH)
                .setSmallIcon(android.R.drawable.ic_media_ff)
                .setContentTitle("프레임 부스트 실행 중")
                .setContentText("왼쪽 위 표시를 길게 누르거나 중지를 누르면 종료돼요")
                .addAction(new Notification.Action.Builder(
                        Icon.createWithResource(this, android.R.drawable.ic_media_pause), "중지", stopPi).build())
                .setOngoing(true)
                .build();
        startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);

        int code = intent.getIntExtra("code", 0);
        @SuppressWarnings("deprecation")
        Intent data = intent.getParcelableExtra("data");
        float scale = intent.getFloatExtra("scale", 0.67f);
        int fps = intent.getIntExtra("fps", 144);

        stopping = false;
        MediaProjectionManager mpm = getSystemService(MediaProjectionManager.class);
        try {
            projection = mpm.getMediaProjection(code, data);
        } catch (Exception e) {
            projection = null;
        }
        if (projection == null) {
            toast("캡처를 시작하지 못했어요");
            stopAll();
            return START_NOT_STICKY;
        }
        // Android 14부터는 가상 디스플레이를 만들기 전에 콜백 등록이 필수
        projection.registerCallback(new MediaProjection.Callback() {
            @Override
            public void onStop() {
                main.post(CaptureService.this::stopAll);
            }
        }, main);

        OverlayService ov = OverlayService.instance;
        if (ov == null) {
            toast("접근성 서비스가 꺼져 있어요");
            stopAll();
            return START_NOT_STICKY;
        }
        ov.startOverlay(projection, scale, fps);
        return START_NOT_STICKY;
    }

    private void stopAll() {
        if (stopping) return;
        stopping = true;
        OverlayService ov = OverlayService.instance;
        if (ov != null) ov.stopOverlay();
        if (projection != null) {
            MediaProjection p = projection;
            projection = null;
            try { p.stop(); } catch (Exception ignored) { }
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void toast(String msg) {
        Toast.makeText(this, msg, Toast.LENGTH_LONG).show();
    }

    @Override
    public void onDestroy() {
        stopAll();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
