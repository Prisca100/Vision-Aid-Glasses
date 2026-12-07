package org.visionaid.depth;

import android.opengl.GLES11Ext;
import android.opengl.GLES20;
import android.opengl.GLSurfaceView;
import android.app.Activity;
import android.media.Image;

import com.google.ar.core.Coordinates2d;
import com.google.ar.core.Frame;
import com.google.ar.core.Session;
import com.google.ar.core.exceptions.NotYetAvailableException;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.FloatBuffer;
import java.util.ArrayList;
import java.util.Collections;

import javax.microedition.khronos.egl.EGLConfig;
import javax.microedition.khronos.opengles.GL10;

final class DepthRenderer implements GLSurfaceView.Renderer {
    interface Listener {
        void onDepth(Float metres);
        void onError(String message);
    }

    private static final float[] QUAD = {
            -1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f
    };
    private static final int DEPTH_SAMPLE_INTERVAL_FRAMES = 3;
    private final Listener listener;
    private final FloatBuffer vertices =
            ByteBuffer.allocateDirect(QUAD.length * 4).order(ByteOrder.nativeOrder())
                    .asFloatBuffer();
    private final FloatBuffer textureCoordinates =
            ByteBuffer.allocateDirect(QUAD.length * 4).order(ByteOrder.nativeOrder())
                    .asFloatBuffer();
    private final float[] transformedCoordinates = new float[QUAD.length];
    private volatile Session session;
    private Session textureSession;
    private int cameraTexture = -1;
    private int program;
    private int frameCount;
    private int viewWidth;
    private int viewHeight;
    private int positionLocation;
    private int textureLocation;
    private int samplerLocation;
    private final ArrayList<Float> recentDistances = new ArrayList<>();

    DepthRenderer(Listener listener) {
        this.listener = listener;
        vertices.put(QUAD).position(0);
    }

    void setSession(Session session) {
        this.session = session;
    }

    @Override
    public void onSurfaceCreated(GL10 unused, EGLConfig config) {
        GLES20.glClearColor(0, 0, 0, 1);
        textureSession = null;
        cameraTexture = createExternalTexture();
        program = createProgram();
        positionLocation = GLES20.glGetAttribLocation(program, "aPosition");
        textureLocation = GLES20.glGetAttribLocation(program, "aTexCoord");
        samplerLocation = GLES20.glGetUniformLocation(program, "sTexture");
    }

    @Override
    public void onSurfaceChanged(GL10 unused, int width, int height) {
        viewWidth = width;
        viewHeight = height;
        GLES20.glViewport(0, 0, width, height);
    }

    @Override
    public void onDrawFrame(GL10 unused) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT | GLES20.GL_DEPTH_BUFFER_BIT);
        Session activeSession = session;
        if (activeSession == null || program == 0) return;

        try {
            if (textureSession != activeSession) {
                activeSession.setCameraTextureNames(new int[]{cameraTexture});
                textureSession = activeSession;
            }
            int rotation = ((Activity) listener).getWindowManager()
                    .getDefaultDisplay().getRotation();
            activeSession.setDisplayGeometry(rotation, viewWidth, viewHeight);
            Frame frame = activeSession.update();
            drawCamera(frame);
            if (++frameCount % DEPTH_SAMPLE_INTERVAL_FRAMES == 0) {
                sampleDepth(frame);
            }
        } catch (Exception error) {
            listener.onError("ARCore frame error: " + error.getMessage());
        }
    }

    private void drawCamera(Frame frame) {
        frame.transformCoordinates2d(
                Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES,
                QUAD,
                Coordinates2d.TEXTURE_NORMALIZED,
                transformedCoordinates);
        textureCoordinates.clear();
        textureCoordinates.put(transformedCoordinates).position(0);

        GLES20.glUseProgram(program);
        GLES20.glEnableVertexAttribArray(positionLocation);
        GLES20.glEnableVertexAttribArray(textureLocation);
        GLES20.glVertexAttribPointer(positionLocation, 2, GLES20.GL_FLOAT,
                false, 0, vertices);
        GLES20.glVertexAttribPointer(textureLocation, 2, GLES20.GL_FLOAT,
                false, 0, textureCoordinates);
        GLES20.glActiveTexture(GLES20.GL_TEXTURE0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, cameraTexture);
        GLES20.glUniform1i(samplerLocation, 0);
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4);
        GLES20.glDisableVertexAttribArray(positionLocation);
        GLES20.glDisableVertexAttribArray(textureLocation);
    }

    private void sampleDepth(Frame frame) {
        try (Image depth = frame.acquireDepthImage16Bits()) {
            Image.Plane plane = depth.getPlanes()[0];
            ByteBuffer buffer = plane.getBuffer().order(ByteOrder.nativeOrder());
            int width = depth.getWidth();
            int height = depth.getHeight();
            int rowStride = plane.getRowStride();
            int pixelStride = plane.getPixelStride();
            int startX = width * 35 / 100;
            int endX = width * 65 / 100;
            int startY = height * 30 / 100;
            int endY = height * 70 / 100;
            ArrayList<Float> samples = new ArrayList<>();

            for (int y = startY; y < endY; y += 2) {
                for (int x = startX; x < endX; x += 2) {
                    int offset = y * rowStride + x * pixelStride;
                    if (offset + 1 >= buffer.limit()) continue;
                    int millimetres = Short.toUnsignedInt(buffer.getShort(offset));
                    float metres = millimetres / 1000f;
                    if (metres >= 0.2f && metres <= 8f) samples.add(metres);
                }
            }

            if (samples.isEmpty()) {
                recentDistances.clear();
                listener.onDepth(null);
                return;
            }

            Collections.sort(samples);
            float spatialDistance = samples.get(samples.size() / 5);
            recentDistances.add(spatialDistance);
            if (recentDistances.size() > 5) recentDistances.remove(0);
            ArrayList<Float> smoothed = new ArrayList<>(recentDistances);
            Collections.sort(smoothed);
            listener.onDepth(smoothed.get(smoothed.size() / 2));
        } catch (NotYetAvailableException error) {
            listener.onDepth(null);
        }
    }

    private int createExternalTexture() {
        int[] texture = new int[1];
        GLES20.glGenTextures(1, texture, 0);
        GLES20.glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture[0]);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE);
        GLES20.glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES,
                GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE);
        return texture[0];
    }

    private int createProgram() {
        String vertexShader =
                "attribute vec4 aPosition;\n" +
                "attribute vec2 aTexCoord;\n" +
                "varying vec2 vTexCoord;\n" +
                "void main() { gl_Position = aPosition; vTexCoord = aTexCoord; }\n";
        String fragmentShader =
                "#extension GL_OES_EGL_image_external : require\n" +
                "precision mediump float;\n" +
                "uniform samplerExternalOES sTexture;\n" +
                "varying vec2 vTexCoord;\n" +
                "void main() { gl_FragColor = texture2D(sTexture, vTexCoord); }\n";
        int vertex = compileShader(GLES20.GL_VERTEX_SHADER, vertexShader);
        int fragment = compileShader(GLES20.GL_FRAGMENT_SHADER, fragmentShader);
        int result = GLES20.glCreateProgram();
        GLES20.glAttachShader(result, vertex);
        GLES20.glAttachShader(result, fragment);
        GLES20.glLinkProgram(result);

        int[] status = new int[1];
        GLES20.glGetProgramiv(result, GLES20.GL_LINK_STATUS, status, 0);
        if (status[0] == 0) {
            String error = GLES20.glGetProgramInfoLog(result);
            GLES20.glDeleteProgram(result);
            throw new IllegalStateException("Could not link camera shader: " + error);
        }
        GLES20.glDeleteShader(vertex);
        GLES20.glDeleteShader(fragment);
        return result;
    }

    private int compileShader(int type, String source) {
        int shader = GLES20.glCreateShader(type);
        GLES20.glShaderSource(shader, source);
        GLES20.glCompileShader(shader);
        int[] status = new int[1];
        GLES20.glGetShaderiv(shader, GLES20.GL_COMPILE_STATUS, status, 0);
        if (status[0] == 0) {
            String error = GLES20.glGetShaderInfoLog(shader);
            GLES20.glDeleteShader(shader);
            throw new IllegalStateException("Could not compile camera shader: " + error);
        }
        return shader;
    }
}
