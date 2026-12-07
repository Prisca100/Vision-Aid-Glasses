// Camera-only distance estimates use typical object heights and an assumed
// vertical field of view. They are not measurements and must not guide walking.
(function (root) {
    const MUSIC_DUCK_DISTANCE_METRES = 2;
    const QUIET_VOLUME_DISTANCE_METRES = 4;
    const FULL_VOLUME_DISTANCE_METRES = 5;
    const MIN_MUSIC_FACTOR_NEARBY = 0.01;

    const TYPICAL_HEIGHT_METRES = {
        person: 1.7,
        bicycle: 1.1,
        car: 1.5,
        motorcycle: 1.2,
        bus: 3.2,
        truck: 2.8,
        bench: 0.85,
        bird: 0.25,
        cat: 0.3,
        dog: 0.55,
        backpack: 0.45,
        handbag: 0.3,
        suitcase: 0.55,
        bottle: 0.25,
        "wine glass": 0.2,
        cup: 0.12,
        chair: 0.9,
        couch: 0.9,
        "potted plant": 0.7,
        "dining table": 0.75,
        toilet: 0.75,
        tv: 0.6,
        laptop: 0.025,
        refrigerator: 1.7,
        oven: 0.85,
        microwave: 0.3,
        sink: 0.85,
        book: 0.25,
        "teddy bear": 0.3
    };

    function estimateDistance(detection, className, frameHeight) {
        const typicalHeight = TYPICAL_HEIGHT_METRES[className];
        if (
            !typicalHeight ||
            !Number.isFinite(detection?.h) ||
            !Number.isFinite(frameHeight) ||
            detection.h <= 0 ||
            frameHeight <= 0
        ) {
            return null;
        }

        const assumedVerticalFov = Math.PI / 3;
        const focalLengthPixels =
            frameHeight / (2 * Math.tan(assumedVerticalFov / 2));
        const distance =
            (typicalHeight * focalLengthPixels) / detection.h;

        return Number.isFinite(distance) && distance >= 0.15 && distance <= 10
            ? distance
            : null;
    }

    function musicLevelForDistance(distance) {
        if (!Number.isFinite(distance)) return 1;
        if (distance <= MUSIC_DUCK_DISTANCE_METRES) {
            return Math.max(
                MIN_MUSIC_FACTOR_NEARBY,
                (distance / MUSIC_DUCK_DISTANCE_METRES) * 0.02
            );
        }

        if (distance <= QUIET_VOLUME_DISTANCE_METRES) {
            return 0.02 +
                ((distance - MUSIC_DUCK_DISTANCE_METRES) /
                    (QUIET_VOLUME_DISTANCE_METRES - MUSIC_DUCK_DISTANCE_METRES)) *
                0.08;
        }

        return Math.min(
            1,
            0.1 + ((distance - QUIET_VOLUME_DISTANCE_METRES) /
                (FULL_VOLUME_DISTANCE_METRES - QUIET_VOLUME_DISTANCE_METRES)) * 0.9
        );
    }

    function updateDetectionStability(previous, detection, frameWidth, requiredFrames = 3) {
        if (
            !detection ||
            !Number.isFinite(frameWidth) ||
            frameWidth <= 0 ||
            !Number.isFinite(detection.x) ||
            !Number.isFinite(detection.w)
        ) {
            return { classId: -1, center: 0, frames: 0, stable: false };
        }

        const center = (detection.x + detection.w / 2) / frameWidth;
        const sameDetection =
            previous?.classId === detection.classId &&
            Math.abs(previous.center - center) <= 0.2;
        const frames = sameDetection ? previous.frames + 1 : 1;

        return {
            classId: detection.classId,
            center,
            frames,
            stable: frames >= requiredFrames
        };
    }

    const api = {
        estimateDistance,
        musicLevelForDistance,
        updateDetectionStability,
        MUSIC_DUCK_DISTANCE_METRES,
        QUIET_VOLUME_DISTANCE_METRES,
        FULL_VOLUME_DISTANCE_METRES,
        MIN_MUSIC_FACTOR_NEARBY
    };
    root.Proximity = api;
    if (typeof module !== "undefined" && module.exports) {
        module.exports = api;
    }
})(globalThis);
