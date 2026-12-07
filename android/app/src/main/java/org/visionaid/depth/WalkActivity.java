package org.visionaid.depth;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.opengl.GLSurfaceView;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import android.widget.Toast;

import com.google.ar.core.ArCoreApk;
import com.google.ar.core.Config;
import com.google.ar.core.Session;
import com.google.ar.core.exceptions.CameraNotAvailableException;
import com.google.ar.core.exceptions.UnavailableApkTooOldException;
import com.google.ar.core.exceptions.UnavailableArcoreNotInstalledException;
import com.google.ar.core.exceptions.UnavailableDeviceNotCompatibleException;
import com.google.ar.core.exceptions.UnavailableSdkTooOldException;
import com.google.ar.core.exceptions.UnavailableUserDeclinedInstallationException;

import java.util.Locale;

public final class WalkActivity extends Activity implements DepthRenderer.Listener {
    private static final int CAMERA_PERMISSION_REQUEST = 7;
    private static final int AUDIO_PICKER_REQUEST = 8;

    private GLSurfaceView surfaceView;
    private DepthRenderer renderer;
    private TextView statusView;
    private TextView distanceView;
    private SeekBar volumeControl;
    private Session session;
    private android.media.MediaPlayer player;
    private TextToSpeech speech;
    private float baseVolume = 0.7f;
    private float currentDistance = Float.NaN;
    private long lastSpokenAt;
    private boolean installRequested;
    private boolean sessionRunning;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildInterface();
        speech = new TextToSpeech(this, result -> {
            if (result == TextToSpeech.SUCCESS) {
                speech.setLanguage(Locale.US);
            }
        });
        if (hasCameraPermission()) {
            statusView.setText("Starting AR depth...");
        } else {
            requestPermissions(
                    new String[]{Manifest.permission.CAMERA}, CAMERA_PERMISSION_REQUEST);
        }
    }

    private void buildInterface() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.BLACK);

        surfaceView = new GLSurfaceView(this);
        surfaceView.setEGLContextClientVersion(2);
        renderer = new DepthRenderer(this);
        surfaceView.setRenderer(renderer);
        surfaceView.setRenderMode(GLSurfaceView.RENDERMODE_CONTINUOUSLY);
        root.addView(surfaceView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));

        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        panel.setPadding(20, 12, 20, 18);
        panel.setBackgroundColor(Color.rgb(20, 20, 20));

        statusView = text("Requesting camera and depth...");
        distanceView = text("Distance unavailable");
        distanceView.setTextSize(25);
        panel.addView(statusView);
        panel.addView(distanceView);

        LinearLayout audioButtons = new LinearLayout(this);
        Button chooseButton = new Button(this);
        chooseButton.setText("Choose music");
        chooseButton.setOnClickListener(view -> chooseMusic());
        Button playButton = new Button(this);
        playButton.setText("Play / pause");
        playButton.setOnClickListener(view -> toggleMusic());
        audioButtons.addView(chooseButton, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        audioButtons.addView(playButton, new LinearLayout.LayoutParams(0,
                ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        panel.addView(audioButtons);

        TextView volumeLabel = text("Music volume");
        panel.addView(volumeLabel);
        volumeControl = new SeekBar(this);
        volumeControl.setMax(100);
        volumeControl.setProgress(70);
        volumeControl.setContentDescription("Music volume");
        volumeControl.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar seekBar, int progress, boolean fromUser) {
                baseVolume = progress / 100f;
                updateMusicVolume();
            }

            @Override public void onStartTrackingTouch(SeekBar seekBar) {}
            @Override public void onStopTrackingTouch(SeekBar seekBar) {}
        });
        panel.addView(volumeControl);

        TextView warning = text(
                "LiDAR/depth range is from the camera to a visible surface. " +
                "This prototype is not a mobility aid and cannot guarantee obstacle detection or safe navigation.");
        panel.addView(warning);
        root.addView(panel, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        setContentView(root);
    }

    private TextView text(String value) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextColor(Color.WHITE);
        view.setTextSize(15);
        view.setGravity(Gravity.CENTER_VERTICAL);
        view.setPadding(0, 5, 0, 5);
        return view;
    }

    private boolean hasCameraPermission() {
        return checkSelfPermission(Manifest.permission.CAMERA)
                == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(
            int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == CAMERA_PERMISSION_REQUEST) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                statusView.setText("Camera permission granted. Starting depth...");
                startDepthSession();
            } else {
                statusView.setText("Camera permission is required for AR depth.");
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        startDepthSession();
    }

    private void startDepthSession() {
        if (surfaceView == null || !hasCameraPermission() || sessionRunning) return;

        try {
            ArCoreApk.InstallStatus installStatus =
                    ArCoreApk.getInstance().requestInstall(this, !installRequested);
            if (installStatus == ArCoreApk.InstallStatus.INSTALL_REQUESTED) {
                installRequested = true;
                return;
            }

            if (session == null) {
                session = new Session(this);
            }
            Config config = new Config(session);
            if (!session.isDepthModeSupported(Config.DepthMode.AUTOMATIC)) {
                statusView.setText("ARCore depth is not supported on this device.");
                return;
            }
            config.setDepthMode(Config.DepthMode.AUTOMATIC);
            session.configure(config);
            renderer.setSession(session);
            surfaceView.onResume();
            session.resume();
            sessionRunning = true;
            statusView.setText("ARCore depth active. Processing on this device.");
        } catch (UnavailableArcoreNotInstalledException
                 | UnavailableApkTooOldException
                 | UnavailableSdkTooOldException
                 | UnavailableDeviceNotCompatibleException
                 | UnavailableUserDeclinedInstallationException error) {
            statusView.setText("ARCore unavailable: " + error.getMessage());
        } catch (CameraNotAvailableException error) {
            statusView.setText("Camera unavailable: " + error.getMessage());
        } catch (Exception error) {
            statusView.setText("Could not start AR depth: " + error.getMessage());
        }
    }

    @Override
    protected void onPause() {
        if (sessionRunning && session != null) session.pause();
        sessionRunning = false;
        if (surfaceView != null) surfaceView.onPause();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (session != null) {
            session.close();
            session = null;
        }
        if (player != null) {
            player.release();
            player = null;
        }
        if (speech != null) {
            speech.stop();
            speech.shutdown();
        }
        super.onDestroy();
    }

    private void chooseMusic() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.setType("audio/*");
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        startActivityForResult(intent, AUDIO_PICKER_REQUEST);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != AUDIO_PICKER_REQUEST || resultCode != RESULT_OK || data == null) return;

        Uri uri = data.getData();
        if (uri == null) return;
        try {
            if (player != null) player.release();
            player = new android.media.MediaPlayer();
            player.setDataSource(this, uri);
            player.setLooping(true);
            player.setOnPreparedListener(mediaPlayer -> {
                mediaPlayer.setVolume(baseVolume, baseVolume);
                mediaPlayer.start();
                updateMusicVolume();
            });
            player.setOnErrorListener((mediaPlayer, what, extra) -> {
                statusView.setText("Could not play the selected audio file.");
                return true;
            });
            player.prepareAsync();
            statusView.setText("Loading selected music...");
        } catch (Exception error) {
            statusView.setText("Could not load music: " + error.getMessage());
        }
    }

    private void toggleMusic() {
        if (player == null) {
            Toast.makeText(this, "Choose an audio file first.", Toast.LENGTH_SHORT).show();
        } else if (player.isPlaying()) {
            player.pause();
        } else {
            player.start();
            updateMusicVolume();
        }
    }

    private void updateMusicVolume() {
        if (player == null) return;
        float factor = 1f;
        if (Float.isFinite(currentDistance)) {
            if (currentDistance <= 2f) {
                factor = Math.max(0.01f, currentDistance / 2f * 0.02f);
            } else if (currentDistance <= 4f) {
                factor = 0.02f + ((currentDistance - 2f) / 2f) * 0.08f;
            } else {
                factor = Math.min(1f, 0.1f + ((currentDistance - 4f) / 1f) * 0.9f);
            }
        }
        float volume = baseVolume * factor;
        player.setVolume(volume, volume);
    }

    @Override
    public void onDepth(Float metres) {
        runOnUiThread(() -> {
            currentDistance = metres == null ? Float.NaN : metres;
            if (metres == null) {
                distanceView.setText("Distance unavailable");
                statusView.setText("No valid depth in the center viewing region.");
            } else {
                distanceView.setText(String.format(Locale.US, "Nearest surface: %.1f m", metres));
                statusView.setText("ARCore depth active. Center-region surface distance.");
                updateMusicVolume();
                announceIfNeeded(metres);
            }
        });
    }

    @Override
    public void onError(String message) {
        runOnUiThread(() -> statusView.setText(message));
    }

    private void announceIfNeeded(float metres) {
        if (metres > 3 || speech == null ||
                speech.isLanguageAvailable(Locale.US) < TextToSpeech.LANG_AVAILABLE) {
            return;
        }
        long now = System.currentTimeMillis();
        if (now - lastSpokenAt < 4000) return;
        lastSpokenAt = now;
        speech.speak(String.format(Locale.US, "Surface about %.1f meters away", metres),
                TextToSpeech.QUEUE_FLUSH, null, "depth-distance");
    }
}
