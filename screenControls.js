
const srcVideo = document.getElementById("video");
const srcOverlay = document.getElementById("overlay");
const rightCanvas = document.getElementById("right-eye");
const rightCtx = rightCanvas.getContext("2d");
const fsBtn = document.getElementById("fullscreen-btn");

// Enter fullscreen & lock landscape when clicked
fsBtn.addEventListener("click", async () => {
    if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => {});
    }
    if (screen.orientation && screen.orientation.lock) {
        await screen.orientation.lock("landscape").catch(() => {});
    }
    document.getElementById("controls").style.opacity = "0.25"; // Dim HUD in headset
});

// Copy video frame + ONNX bounding box overlay to the Right Eye every frame
function syncRightEye() {
    if (srcVideo.videoWidth > 0 && srcVideo.videoHeight > 0) {
        if (rightCanvas.width !== srcVideo.videoWidth || rightCanvas.height !== srcVideo.videoHeight) {
            rightCanvas.width = srcVideo.videoWidth;
            rightCanvas.height = srcVideo.videoHeight;
        }
        rightCtx.clearRect(0, 0, rightCanvas.width, rightCanvas.height);
        // 1. Draw camera frame
        rightCtx.drawImage(srcVideo, 0, 0, rightCanvas.width, rightCanvas.height);
        // 2. Draw your ONNX detection boxes on top
        rightCtx.drawImage(srcOverlay, 0, 0, rightCanvas.width, rightCanvas.height);
    }
    requestAnimationFrame(syncRightEye);
}
requestAnimationFrame(syncRightEye);
