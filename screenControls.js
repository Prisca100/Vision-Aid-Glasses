// Headset view: the right-eye copy of the camera, and fullscreen.

const stereoWrapper = document.getElementById("stereo-wrapper");
const rightCanvas = document.getElementById("right-eye");
const rightCtx = rightCanvas.getContext("2d");
const navLayer = document.getElementById("nav-overlay");
const fsBtn = document.getElementById("fullscreen-btn");

// Enter fullscreen & lock landscape when clicked
fsBtn.addEventListener("click", async () => {
    unlockAudio();
    document.body.classList.add("headset-mode"); // Dims the controls

    if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen().catch(() => {});
    }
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

// The buttons can't be reached once the phone is in a headset, so a tap anywhere
// (such as a Cardboard headset's button) starts Voice Find. This only applies to
// pages that have data-tap-to-talk on the stereo wrapper.
stereoWrapper.addEventListener("click", () => {
    if (
        "tapToTalk" in stereoWrapper.dataset &&
        document.body.classList.contains("headset-mode")
    ) {
        startVoiceFind();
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
        // 3. And the navigation arrow, if the page has one
        if (navLayer && navLayer.width > 0 && navLayer.height > 0) {
            rightCtx.drawImage(navLayer, 0, 0, rightCanvas.width, rightCanvas.height);
        }
        rightEyeHasImage = true;
    } else if (rightEyeHasImage) {
        // The camera stopped, so don't leave its last frame on screen
        rightCtx.clearRect(0, 0, rightCanvas.width, rightCanvas.height);
        rightEyeHasImage = false;
    }
    requestAnimationFrame(syncRightEye);
}
requestAnimationFrame(syncRightEye);


// ---------- Typing instead of talking ----------

// On the Quest, tapping the box opens the headset's own keyboard. The immersive
// view has a keyboard of its own (see immersive.js).
const typeBtn = document.getElementById('type-btn');
const typeForm = document.getElementById('type-form');
const typeInput = document.getElementById('type-input');
const classList = document.getElementById('class-list');

if (typeBtn && typeForm && typeInput) {
    typeBtn.addEventListener('click', () => {
        typeForm.hidden = !typeForm.hidden;
        typeBtn.setAttribute('aria-expanded', String(!typeForm.hidden));
        if (!typeForm.hidden) typeInput.focus();
    });

    // Suggest the objects the model knows, once it has loaded.
    typeInput.addEventListener('focus', () => {
        if (!classList || classList.options.length || CLASS_NAMES.length === 0) return;
        for (const name of CLASS_NAMES) {
            const option = document.createElement('option');
            option.value = name;
            classList.append(option);
        }
    });

    typeForm.addEventListener('submit', (event) => {
        event.preventDefault();
        const text = typeInput.value;
        typeInput.value = '';
        typeForm.hidden = true;
        typeBtn.setAttribute('aria-expanded', 'false');
        runTypedCommand(text);
    });
}
