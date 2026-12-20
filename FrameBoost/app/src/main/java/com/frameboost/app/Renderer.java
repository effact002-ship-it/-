package com.frameboost.app;

import android.graphics.SurfaceTexture;
import android.opengl.EGL14;
import android.opengl.EGLConfig;
import android.opengl.EGLContext;
import android.opengl.EGLDisplay;
import android.opengl.EGLSurface;
import android.opengl.GLES11Ext;
import android.opengl.GLES30;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Log;
import android.view.Choreographer;
import android.view.Surface;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * 영상 프레임 입력 -> 움직임(광학 흐름) 계산 -> 중간 프레임 합성 -> 화면 출력.
 *
 * 흐름
 *  1) 플레이어가 입력 Surface로 프레임을 보내면 RGBA 텍스처로 복사하고, 1/4 크기 밝기 텍스처와 밉맵을 만든다.
 *  2) 아주 작은 썸네일로 직전 그림과 같은지(애니의 같은 그림 반복) 판별한다.
 *  3) 새 그림이면 직전 그림 -> 새 그림 사이의 움직임을 GPU 블록 매칭으로 계산한다.
 *  4) 디스플레이 주사율마다 두 그림 사이 시점 t의 중간 프레임을 그린다.
 *     (그림 한 장 간격만큼 늦게 보여주는 대신, 다음 그림을 알고 있으니 정확하게 보간된다)
 */
public class Renderer implements Choreographer.FrameCallback, SurfaceTexture.OnFrameAvailableListener {

    public interface Listener {
        void onInputSurface(Surface s);
        void onStats(int srcFps, int outFps);
        void onError(String msg);
    }

    private static final String TAG = "FrameBoost";
    private static final long MAX_INTERVAL_NS = 150_000_000L; // 이보다 길게 멈췄다 바뀌면(일시정지, 탐색) 바로 전환
    private static final float DUP_THRESHOLD = 0.8f;          // 썸네일 평균 차이(0~255)
    private static final int THUMB_LEVEL = 3;                 // luma(1/4)의 3단계 밉 = 원본의 1/32
    private static final float OCCLUSION = 0.15f;

    private final HandlerThread thread = new HandlerThread("FrameBoostGL");
    private Handler gl;
    private final Handler main = new Handler(Looper.getMainLooper());

    private final Surface outSurface;
    private int outW, outH;
    private final int maxFps;
    private final Listener listener;

    volatile boolean interpolate = true;
    private boolean running = false;

    // EGL
    private EGLDisplay dpy;
    private EGLContext ctx;
    private EGLSurface eglSurf;

    // GL 자원
    private int progCopy, progLuma, progFlow, progSmooth, progInterp, progBlit;
    private int oesTex;
    private SurfaceTexture st;
    private Surface stSurface;
    private int capW, capH; // 영상 크기 (0이면 아직 모름)
    private final int[] frameTex = new int[3], frameFbo = new int[3], lumaTex = new int[3];
    private int lumaFbo;
    private int lumaW, lumaH;
    private int coarseW, coarseH, fineW, fineH;
    private int flowCoarseTex, flowCoarseFbo, flowFineTex, flowFineFbo, flowSmoothTex, flowSmoothFbo;
    private int thumbW, thumbH;
    private ByteBuffer thumbBuf;
    private final byte[][] thumbs = new byte[3][];
    private final float[] stMat = new float[16];

    // 재생 상태
    private int cur = -1, next = -1;
    private long lastArrival, segStart, segDur;
    private long lastRender, statT0;
    private int srcCount, outCount;
    private boolean dirty = true;
    private boolean wasInSegment = false;

    public Renderer(Surface out, int w, int h, int maxFps, Listener l) {
        this.outSurface = out;
        this.outW = w;
        this.outH = h;
        this.maxFps = maxFps;
        this.listener = l;
    }

    public void start() {
        thread.start();
        gl = new Handler(thread.getLooper());
        gl.post(() -> {
            try {
                init();
            } catch (Throwable e) {
                Log.e(TAG, "init failed", e);
                String msg = String.valueOf(e.getMessage());
                main.post(() -> listener.onError(msg));
            }
        });
    }

    public void resize(int w, int h) {
        gl.post(() -> { outW = w; outH = h; dirty = true; });
    }

    public void setVideoSize(int w, int h) {
        gl.post(() -> {
            try {
                allocate(w, h);
            } catch (Throwable e) {
                Log.e(TAG, "allocate failed", e);
                String msg = String.valueOf(e.getMessage());
                main.post(() -> listener.onError(msg));
            }
        });
    }

    public void release() {
        CountDownLatch latch = new CountDownLatch(1);
        gl.post(() -> { cleanup(); latch.countDown(); });
        try { latch.await(1, TimeUnit.SECONDS); } catch (InterruptedException ignored) { }
        thread.quitSafely();
    }

    // ------------------------------------------------------------------ 초기화

    private void init() {
        setupEgl();

        String ext = GLES30.glGetString(GLES30.GL_EXTENSIONS);
        if (ext == null || !(ext.contains("GL_EXT_color_buffer_half_float") || ext.contains("GL_EXT_color_buffer_float"))) {
            throw new RuntimeException("GPU가 half float 렌더링을 지원하지 않아요");
        }

        int[] vao = new int[1];
        GLES30.glGenVertexArrays(1, vao, 0);
        GLES30.glBindVertexArray(vao[0]);

        progCopy = program(VS, FS_COPY_OES);
        progLuma = program(VS, FS_LUMA);
        progFlow = program(VS, FS_FLOW);
        progSmooth = program(VS, FS_SMOOTH);
        progInterp = program(VS, FS_INTERP);
        progBlit = program(VS, FS_BLIT);

        int[] t = new int[1];
        GLES30.glGenTextures(1, t, 0);
        oesTex = t[0];
        GLES30.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTex);
        GLES30.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES30.GL_TEXTURE_MIN_FILTER, GLES30.GL_LINEAR);
        GLES30.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR);
        GLES30.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE);
        GLES30.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE);

        st = new SurfaceTexture(oesTex);
        st.setOnFrameAvailableListener(this, gl);
        stSurface = new Surface(st);

        try {
            outSurface.setFrameRate(maxFps, Surface.FRAME_RATE_COMPATIBILITY_DEFAULT);
        } catch (Throwable ignored) { }

        running = true;
        Choreographer.getInstance().postFrameCallback(this);
        Surface s = stSurface;
        main.post(() -> listener.onInputSurface(s));
    }

    /** 영상 크기에 맞춰 작업용 텍스처를 만든다. 크기가 바뀌면 다시 만든다. */
    private void allocate(int w, int h) {
        if (w == capW && h == capH) return;
        freeFrameResources();
        capW = w;
        capH = h;

        lumaW = Math.max(1, capW / 4);
        lumaH = Math.max(1, capH / 4);
        int lumaLevels = 1 + (int) Math.floor(Math.log(Math.max(lumaW, lumaH)) / Math.log(2));
        coarseW = Math.max(1, lumaW >> 2);
        coarseH = Math.max(1, lumaH >> 2);
        fineW = Math.max(1, lumaW >> 1);
        fineH = Math.max(1, lumaH >> 1);
        thumbW = Math.max(1, lumaW >> THUMB_LEVEL);
        thumbH = Math.max(1, lumaH >> THUMB_LEVEL);
        thumbBuf = ByteBuffer.allocateDirect(thumbW * thumbH * 4).order(ByteOrder.nativeOrder());

        for (int i = 0; i < 3; i++) {
            frameTex[i] = newTex(1, GLES30.GL_RGBA8, capW, capH, GLES30.GL_LINEAR);
            frameFbo[i] = newFbo(frameTex[i]);
            lumaTex[i] = newTex(lumaLevels, GLES30.GL_R8, lumaW, lumaH, GLES30.GL_LINEAR_MIPMAP_NEAREST);
            thumbs[i] = new byte[thumbW * thumbH];
        }
        lumaFbo = newFbo(lumaTex[0]);

        flowCoarseTex = newTex(1, GLES30.GL_RGBA16F, coarseW, coarseH, GLES30.GL_LINEAR);
        flowCoarseFbo = newFbo(flowCoarseTex);
        flowFineTex = newTex(1, GLES30.GL_RGBA16F, fineW, fineH, GLES30.GL_LINEAR);
        flowFineFbo = newFbo(flowFineTex);
        flowSmoothTex = newTex(1, GLES30.GL_RGBA16F, fineW, fineH, GLES30.GL_LINEAR);
        flowSmoothFbo = newFbo(flowSmoothTex);

        cur = -1;
        next = -1;
        dirty = true;
    }

    private void freeFrameResources() {
        if (capW == 0) return;
        int[] tex = {frameTex[0], frameTex[1], frameTex[2], lumaTex[0], lumaTex[1], lumaTex[2],
                flowCoarseTex, flowFineTex, flowSmoothTex};
        int[] fbo = {frameFbo[0], frameFbo[1], frameFbo[2], lumaFbo, flowCoarseFbo, flowFineFbo, flowSmoothFbo};
        GLES30.glDeleteTextures(tex.length, tex, 0);
        GLES30.glDeleteFramebuffers(fbo.length, fbo, 0);
        capW = 0;
        capH = 0;
    }

    private void setupEgl() {
        dpy = EGL14.eglGetDisplay(EGL14.EGL_DEFAULT_DISPLAY);
        int[] ver = new int[2];
        if (!EGL14.eglInitialize(dpy, ver, 0, ver, 1)) throw new RuntimeException("EGL 초기화 실패");
        int[] attr = {
                EGL14.EGL_RED_SIZE, 8, EGL14.EGL_GREEN_SIZE, 8, EGL14.EGL_BLUE_SIZE, 8, EGL14.EGL_ALPHA_SIZE, 8,
                EGL14.EGL_RENDERABLE_TYPE, 0x40 /* EGL_OPENGL_ES3_BIT_KHR */,
                EGL14.EGL_SURFACE_TYPE, EGL14.EGL_WINDOW_BIT,
                EGL14.EGL_NONE};
        EGLConfig[] cfg = new EGLConfig[1];
        int[] num = new int[1];
        if (!EGL14.eglChooseConfig(dpy, attr, 0, cfg, 0, 1, num, 0) || num[0] == 0) {
            throw new RuntimeException("EGL 설정을 찾지 못했어요");
        }
        ctx = EGL14.eglCreateContext(dpy, cfg[0], EGL14.EGL_NO_CONTEXT,
                new int[]{EGL14.EGL_CONTEXT_CLIENT_VERSION, 3, EGL14.EGL_NONE}, 0);
        eglSurf = EGL14.eglCreateWindowSurface(dpy, cfg[0], outSurface, new int[]{EGL14.EGL_NONE}, 0);
        if (!EGL14.eglMakeCurrent(dpy, eglSurf, eglSurf, ctx)) throw new RuntimeException("EGL makeCurrent 실패");
    }

    private void cleanup() {
        running = false;
        try { Choreographer.getInstance().removeFrameCallback(this); } catch (Throwable ignored) { }
        if (st != null) { st.setOnFrameAvailableListener(null); st.release(); st = null; }
        if (stSurface != null) { stSurface.release(); stSurface = null; }
        if (dpy != null) {
            EGL14.eglMakeCurrent(dpy, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_SURFACE, EGL14.EGL_NO_CONTEXT);
            if (eglSurf != null) EGL14.eglDestroySurface(dpy, eglSurf);
            if (ctx != null) EGL14.eglDestroyContext(dpy, ctx);
            eglSurf = null;
            ctx = null;
            dpy = null;
        }
    }

    // ------------------------------------------------------------------ 입력 프레임 처리

    @Override
    public void onFrameAvailable(SurfaceTexture s) {
        if (!running) return;
        try {
            st.updateTexImage(); // 크기를 몰라도 버퍼는 반드시 소비해야 디코더가 멈추지 않는다
            st.getTransformMatrix(stMat);
            if (capW > 0) processFrame();
        } catch (Throwable e) {
            Log.e(TAG, "frame", e);
        }
    }

    private int writeSlot() {
        for (int i = 0; i < 3; i++) if (i != cur && i != next) return i;
        return 0;
    }

    private void processFrame() {
        int w = writeSlot();

        // 1) OES -> RGBA 텍스처
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, frameFbo[w]);
        GLES30.glViewport(0, 0, capW, capH);
        GLES30.glUseProgram(progCopy);
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0);
        GLES30.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, oesTex);
        u1i(progCopy, "tex", 0);
        GLES30.glUniformMatrix4fv(GLES30.glGetUniformLocation(progCopy, "stMat"), 1, false, stMat, 0);
        draw();

        // 2) 1/4 크기 밝기 + 밉맵
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, lumaFbo);
        GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, lumaTex[w], 0);
        GLES30.glViewport(0, 0, lumaW, lumaH);
        GLES30.glUseProgram(progLuma);
        bind2D(0, frameTex[w]);
        u1i(progLuma, "tex", 0);
        u2f(progLuma, "texel", 1f / capW, 1f / capH);
        draw();
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, lumaTex[w]);
        GLES30.glGenerateMipmap(GLES30.GL_TEXTURE_2D);

        // 3) 썸네일 읽기 (같은 그림 반복 판별)
        GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, lumaTex[w], THUMB_LEVEL);
        thumbBuf.position(0);
        GLES30.glReadPixels(0, 0, thumbW, thumbH, GLES30.GL_RGBA, GLES30.GL_UNSIGNED_BYTE, thumbBuf);
        int n = thumbW * thumbH;
        byte[] th = thumbs[w];
        for (int i = 0; i < n; i++) th[i] = thumbBuf.get(i * 4);

        int ref = next >= 0 ? next : cur;
        boolean distinct = true;
        if (ref >= 0) {
            byte[] r = thumbs[ref];
            long d = 0;
            for (int i = 0; i < n; i++) d += Math.abs((th[i] & 0xff) - (r[i] & 0xff));
            distinct = d > DUP_THRESHOLD * n;
        }
        if (distinct) onDistinct(w);
    }

    private void onDistinct(int w) {
        long now = System.nanoTime();
        srcCount++;
        dirty = true;
        if (cur < 0) {
            cur = w;
            lastArrival = now;
            return;
        }
        if (next >= 0) cur = next;
        next = w;
        long interval = now - lastArrival;
        lastArrival = now;
        segStart = now;
        if (interval > MAX_INTERVAL_NS) {
            segDur = 0;
        } else {
            segDur = interval;
            computeFlow(cur, next);
        }
    }

    private void computeFlow(int a, int b) {
        // 거친 단계: 1/16 해상도에서 ±6칸 탐색
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, flowCoarseFbo);
        GLES30.glViewport(0, 0, coarseW, coarseH);
        GLES30.glUseProgram(progFlow);
        bind2D(0, lumaTex[a]);
        bind2D(1, lumaTex[b]);
        bind2D(2, flowSmoothTex); // usePrev=0이라 읽지 않지만, 쓰는 중인 텍스처와 겹치지 않게 묶어 둔다
        u1i(progFlow, "A", 0);
        u1i(progFlow, "B", 1);
        u1i(progFlow, "prevFlow", 2);
        u1f(progFlow, "lod", 2f);
        u2f(progFlow, "texel", 1f / coarseW, 1f / coarseH);
        u1i(progFlow, "radius", 6);
        u1f(progFlow, "psz", 1.5f);
        u1i(progFlow, "usePrev", 0);
        u1f(progFlow, "lambda", 0.01f);
        draw();

        // 세밀 단계: 1/8 해상도에서 ±2칸 보정
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, flowFineFbo);
        GLES30.glViewport(0, 0, fineW, fineH);
        bind2D(2, flowCoarseTex);
        u1f(progFlow, "lod", 1f);
        u2f(progFlow, "texel", 1f / fineW, 1f / fineH);
        u1i(progFlow, "radius", 2);
        u1i(progFlow, "usePrev", 1);
        draw();

        // 부드럽게: 신뢰도(매칭 오차) 가중 평균
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, flowSmoothFbo);
        GLES30.glViewport(0, 0, fineW, fineH);
        GLES30.glUseProgram(progSmooth);
        bind2D(0, flowFineTex);
        u1i(progSmooth, "src", 0);
        u2f(progSmooth, "texel", 1f / fineW, 1f / fineH);
        draw();
    }

    // ------------------------------------------------------------------ 출력

    @Override
    public void doFrame(long frameTimeNanos) {
        if (!running) return;
        Choreographer.getInstance().postFrameCallback(this);

        long minInterval = 1_000_000_000L / maxFps;
        if (frameTimeNanos - lastRender < minInterval - 2_000_000L) return;

        boolean inSegment = interpolate && cur >= 0 && next >= 0 && segDur > 0
                && System.nanoTime() - segStart < segDur;
        if (!inSegment && !dirty && !wasInSegment) {
            // 화면이 바뀔 게 없으면 그리지 않아 배터리 절약
            reportStats(frameTimeNanos);
            return;
        }
        lastRender = frameTimeNanos;
        dirty = false;
        wasInSegment = inSegment; // 구간이 끝난 직후 한 번 더 그려 마지막 그림으로 맞춘다

        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, 0);
        GLES30.glViewport(0, 0, outW, outH);
        GLES30.glClearColor(0f, 0f, 0f, 1f);
        GLES30.glClear(GLES30.GL_COLOR_BUFFER_BIT);

        if (cur >= 0 && capW > 0) {
            // 영상 비율 유지 (남는 부분은 검은 여백)
            float va = capW / (float) capH, oa = outW / (float) outH;
            int vw, vh;
            if (va > oa) { vw = outW; vh = Math.round(outW / va); }
            else { vh = outH; vw = Math.round(outH * va); }
            GLES30.glViewport((outW - vw) / 2, (outH - vh) / 2, vw, vh);

            if (next < 0) {
                blit(cur);
            } else if (!inSegment) {
                blit(next);
            } else {
                float t = (System.nanoTime() - segStart) / (float) segDur;
                interp(cur, next, Math.max(0f, Math.min(1f, t)));
            }
        }

        EGL14.eglSwapBuffers(dpy, eglSurf);
        outCount++;
        reportStats(frameTimeNanos);
    }

    private void reportStats(long frameTimeNanos) {
        if (frameTimeNanos - statT0 >= 1_000_000_000L) {
            int s = srcCount, o = outCount;
            srcCount = 0;
            outCount = 0;
            statT0 = frameTimeNanos;
            main.post(() -> listener.onStats(s, o));
        }
    }

    private void blit(int slot) {
        GLES30.glUseProgram(progBlit);
        bind2D(0, frameTex[slot]);
        u1i(progBlit, "tex", 0);
        draw();
    }

    private void interp(int a, int b, float t) {
        GLES30.glUseProgram(progInterp);
        bind2D(0, frameTex[a]);
        bind2D(1, frameTex[b]);
        bind2D(2, flowSmoothTex);
        u1i(progInterp, "FA", 0);
        u1i(progInterp, "FB", 1);
        u1i(progInterp, "flow", 2);
        u1f(progInterp, "t", t);
        u1f(progInterp, "occl", OCCLUSION);
        draw();
    }

    // ------------------------------------------------------------------ GL 도우미

    private static void draw() {
        GLES30.glDrawArrays(GLES30.GL_TRIANGLES, 0, 3);
    }

    private static void bind2D(int unit, int tex) {
        GLES30.glActiveTexture(GLES30.GL_TEXTURE0 + unit);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, tex);
    }

    private static void u1i(int p, String n, int v) { GLES30.glUniform1i(GLES30.glGetUniformLocation(p, n), v); }
    private static void u1f(int p, String n, float v) { GLES30.glUniform1f(GLES30.glGetUniformLocation(p, n), v); }
    private static void u2f(int p, String n, float a, float b) { GLES30.glUniform2f(GLES30.glGetUniformLocation(p, n), a, b); }

    private static int newTex(int levels, int fmt, int w, int h, int minFilter) {
        int[] t = new int[1];
        GLES30.glGenTextures(1, t, 0);
        GLES30.glBindTexture(GLES30.GL_TEXTURE_2D, t[0]);
        GLES30.glTexStorage2D(GLES30.GL_TEXTURE_2D, levels, fmt, w, h);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MIN_FILTER, minFilter);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_MAG_FILTER, GLES30.GL_LINEAR);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE);
        GLES30.glTexParameteri(GLES30.GL_TEXTURE_2D, GLES30.GL_TEXTURE_WRAP_T, GLES30.GL_CLAMP_TO_EDGE);
        return t[0];
    }

    private static int newFbo(int tex) {
        int[] f = new int[1];
        GLES30.glGenFramebuffers(1, f, 0);
        GLES30.glBindFramebuffer(GLES30.GL_FRAMEBUFFER, f[0]);
        GLES30.glFramebufferTexture2D(GLES30.GL_FRAMEBUFFER, GLES30.GL_COLOR_ATTACHMENT0, GLES30.GL_TEXTURE_2D, tex, 0);
        int status = GLES30.glCheckFramebufferStatus(GLES30.GL_FRAMEBUFFER);
        if (status != GLES30.GL_FRAMEBUFFER_COMPLETE) throw new RuntimeException("FBO 생성 실패: " + status);
        return f[0];
    }

    private static int shader(int type, String src) {
        int s = GLES30.glCreateShader(type);
        GLES30.glShaderSource(s, src);
        GLES30.glCompileShader(s);
        int[] ok = new int[1];
        GLES30.glGetShaderiv(s, GLES30.GL_COMPILE_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException("셰이더 컴파일 실패: " + GLES30.glGetShaderInfoLog(s));
        return s;
    }

    private static int program(String vs, String fs) {
        int p = GLES30.glCreateProgram();
        GLES30.glAttachShader(p, shader(GLES30.GL_VERTEX_SHADER, vs));
        GLES30.glAttachShader(p, shader(GLES30.GL_FRAGMENT_SHADER, fs));
        GLES30.glLinkProgram(p);
        int[] ok = new int[1];
        GLES30.glGetProgramiv(p, GLES30.GL_LINK_STATUS, ok, 0);
        if (ok[0] == 0) throw new RuntimeException("셰이더 링크 실패: " + GLES30.glGetProgramInfoLog(p));
        return p;
    }

    // ------------------------------------------------------------------ 셰이더

    /** 정점 버퍼 없이 화면 전체를 덮는 삼각형 하나. */
    private static final String VS =
            "#version 300 es\n"
            + "out vec2 uv;\n"
            + "void main(){\n"
            + "  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n"
            + "  uv = p;\n"
            + "  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n"
            + "}\n";

    private static final String FS_COPY_OES =
            "#version 300 es\n"
            + "#extension GL_OES_EGL_image_external_essl3 : require\n"
            + "precision mediump float;\n"
            + "uniform samplerExternalOES tex;\n"
            + "uniform mat4 stMat;\n"
            + "in vec2 uv; out vec4 o;\n"
            + "void main(){ o = vec4(texture(tex, (stMat * vec4(uv, 0.0, 1.0)).xy).rgb, 1.0); }\n";

    private static final String FS_LUMA =
            "#version 300 es\n"
            + "precision mediump float;\n"
            + "uniform sampler2D tex; uniform vec2 texel;\n"
            + "in vec2 uv; out vec4 o;\n"
            + "void main(){\n"
            + "  vec3 c = texture(tex, uv + texel * vec2(-1.0, -1.0)).rgb\n"
            + "         + texture(tex, uv + texel * vec2( 1.0, -1.0)).rgb\n"
            + "         + texture(tex, uv + texel * vec2(-1.0,  1.0)).rgb\n"
            + "         + texture(tex, uv + texel * vec2( 1.0,  1.0)).rgb;\n"
            + "  o = vec4(dot(c * 0.25, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);\n"
            + "}\n";

    /** 블록 매칭: A의 각 지점이 B에서 어디로 이동했는지(uv 단위) + 매칭 오차. */
    private static final String FS_FLOW =
            "#version 300 es\n"
            + "precision highp float;\n"
            + "uniform sampler2D A; uniform sampler2D B; uniform sampler2D prevFlow;\n"
            + "uniform float lod; uniform vec2 texel; uniform int radius; uniform float psz;\n"
            + "uniform int usePrev; uniform float lambda;\n"
            + "in vec2 uv; out vec4 o;\n"
            + "float cost(vec2 d){\n"
            + "  float s = 0.0;\n"
            + "  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {\n"
            + "    vec2 off = vec2(float(i), float(j)) * texel * psz;\n"
            + "    s += abs(textureLod(A, uv + off, lod).r - textureLod(B, uv + off + d, lod).r);\n"
            + "  }\n"
            + "  return s;\n"
            + "}\n"
            + "void main(){\n"
            + "  vec2 base = usePrev == 1 ? textureLod(prevFlow, uv, 0.0).rg : vec2(0.0);\n"
            + "  float best = 1e9; vec2 bd = base;\n"
            + "  for (int y = -radius; y <= radius; y++) for (int x = -radius; x <= radius; x++) {\n"
            + "    vec2 d = base + vec2(float(x), float(y)) * texel;\n"
            + "    float c = cost(d) + lambda * length(d / texel);\n"
            + "    if (c < best) { best = c; bd = d; }\n"
            + "  }\n"
            + "  o = vec4(bd, best, 1.0);\n"
            + "}\n";

    private static final String FS_SMOOTH =
            "#version 300 es\n"
            + "precision highp float;\n"
            + "uniform sampler2D src; uniform vec2 texel;\n"
            + "in vec2 uv; out vec4 o;\n"
            + "void main(){\n"
            + "  vec2 acc = vec2(0.0); float ws = 0.0;\n"
            + "  for (int j = -2; j <= 2; j++) for (int i = -2; i <= 2; i++) {\n"
            + "    vec4 f = texture(src, uv + vec2(float(i), float(j)) * texel);\n"
            + "    float w = 1.0 / (1.0 + f.b * 20.0) / (1.0 + float(i * i + j * j) * 0.3);\n"
            + "    acc += f.rg * w; ws += w;\n"
            + "  }\n"
            + "  o = vec4(acc / ws, 0.0, 1.0);\n"
            + "}\n";

    /** t 시점의 중간 프레임. 두 결과가 크게 다르면(가려짐/장면 전환) 가까운 쪽 프레임을 사용. */
    private static final String FS_INTERP =
            "#version 300 es\n"
            + "precision highp float;\n"
            + "uniform sampler2D FA; uniform sampler2D FB; uniform sampler2D flow;\n"
            + "uniform float t; uniform float occl;\n"
            + "in vec2 uv; out vec4 o;\n"
            + "void main(){\n"
            + "  vec2 f = texture(flow, uv).rg;\n"
            + "  vec4 a = texture(FA, uv - t * f);\n"
            + "  vec4 b = texture(FB, uv + (1.0 - t) * f);\n"
            + "  float diff = (abs(a.r - b.r) + abs(a.g - b.g) + abs(a.b - b.b)) / 3.0;\n"
            + "  vec4 m = mix(a, b, t);\n"
            + "  vec4 near = t < 0.5 ? a : b;\n"
            + "  o = vec4(mix(m, near, smoothstep(occl * 0.5, occl, diff)).rgb, 1.0);\n"
            + "}\n";

    private static final String FS_BLIT =
            "#version 300 es\n"
            + "precision mediump float;\n"
            + "uniform sampler2D tex;\n"
            + "in vec2 uv; out vec4 o;\n"
            + "void main(){ o = vec4(texture(tex, uv).rgb, 1.0); }\n";
}
