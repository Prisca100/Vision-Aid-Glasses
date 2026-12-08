// Headset view: the right-eye copy of the camera, and fullscreen.

const stereoWrapper = document.getElementById("stereo-wrapper");
const rightCanvas = document.getElementById("right-eye");
const rightCtx = rightCanvas.getContext("2d");
const fsBtn = document.getElementById("fullscreen-btn");

// Enter fullscreen & lock landscape when clicked
fsBtn.addEventListener("click", async () => {
    unlockAudio();
    if (!document.documentElement.requestFullscreen) {
        status.textContent = "Fullscreen is not supported in this browser.";
        return;
    }

    try {
        await document.documentElement.requestFullscreen();
    } catch (error) {
        status.textContent = "Could not enter fullscreen: " + error.message;
        return;
    }

    document.body.classList.add("headset-mode");
    if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
    }
});

// Bring the controls back after leaving fullscreen
document.addEventListener("fullscreenchange", () => {
    if (!document.fullscreenElement) {
        document.body.classList.remove("headset-mode");
    }
});

// Copy video frame + ONNX bounding box overlay to the Right Eye every frame
let rightEyeHasImage = false;

function syncRightEye() {
    if (video.videoWidth > 0 && video.videoHeight > 0) {
        if (rightCanvas.width !== video.videoWidth || rightCanvas.height !== video.videoHeight) {
            rightCanvas.width = video.videoWidth;
            rightCanvas.height = video.videoHeight;
        }
        // 1. Draw camera frame
        rightCtx.drawImage(video, 0, 0, rightCanvas.width, rightCanvas.height);
        // 2. Draw your ONNX detection boxes on top
        rightCtx.drawImage(canvas, 0, 0, rightCanvas.width, rightCanvas.height);
        rightEyeHasImage = true;
    } else if (rightEyeHasImage) {
        // The camera stopped, so don't leave its last frame on screen
        rightCtx.clearRect(0, 0, rightCanvas.width, rightCanvas.height);
        rightEyeHasImage = false;
    }
    requestAnimationFrame(syncRightEye);
}
requestAnimationFrame(syncRightEye);
