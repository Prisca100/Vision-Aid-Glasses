import ARKit
import Combine
import CoreImage
import CoreML
import ImageIO
import SwiftUI
import UIKit
import Vision

struct DetectedObjectBox {
    let bounds: CGRect
    let classIdentifier: String
}

@MainActor
final class LiDARDepthModel: NSObject, ObservableObject {
    @Published private(set) var distance: Float?
    @Published private(set) var detectedObject: String?
    @Published private(set) var detectedObjectDistance: Float?
    @Published private(set) var objectBoxes: [DetectedObjectBox] = []
    @Published private(set) var cameraImage: UIImage?
    @Published private(set) var status = "Starting depth camera..."

    private let session = ARSession()
    private let imageContext = CIContext()
    private var recentDistances: [Float] = []
    private var lastPreviewAt = -Double.infinity
    private var hasStarted = false
    private let visionQueue = DispatchQueue(
        label: "org.visionaid.depth.object-detection",
        qos: .userInitiated
    )
    private var visionRequest: VNCoreMLRequest?
    private var lastObjectRequestAt = -Double.infinity
    private var candidateClass: String?
    private var candidateBounds: CGRect?
    private var candidateCenter = CGPoint.zero
    private var candidateFrames = 0
    private var recentObjectDistances: [Float] = []

    func start() {
        guard !hasStarted else { return }
        hasStarted = true
        distance = nil
        detectedObject = nil
        detectedObjectDistance = nil
        objectBoxes = []
        recentDistances.removeAll(keepingCapacity: true)
        recentObjectDistances.removeAll(keepingCapacity: true)
        candidateClass = nil
        candidateBounds = nil
        candidateFrames = 0
        session.delegate = self

        guard ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) else {
            status = "LiDAR scene depth is unavailable on this iPhone."
            return
        }
        let configuration = ARWorldTrackingConfiguration()
        configuration.frameSemantics.insert(.sceneDepth)
        session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
        status = "LiDAR depth active. Camera and depth are processed on this device."
        loadObjectDetector()
    }

    func stop() {
        session.pause()
        hasStarted = false
    }

    func setStatus(_ message: String) {
        status = message
    }

    private func updateDepth(_ frame: ARFrame) {
        updateCameraImage(frame)
        detectObject(in: frame)

        guard let depthData = frame.sceneDepth else {
            distance = nil
            detectedObjectDistance = nil
            recentObjectDistances.removeAll(keepingCapacity: true)
            status = "No depth data in the current camera frame."
            return
        }

        let depthMap = depthData.depthMap
        CVPixelBufferLockBaseAddress(depthMap, .readOnly)
        defer { CVPixelBufferUnlockBaseAddress(depthMap, .readOnly) }

        guard
            let baseAddress = CVPixelBufferGetBaseAddress(depthMap),
            CVPixelBufferGetPixelFormatType(depthMap) == kCVPixelFormatType_DepthFloat32
        else {
            distance = nil
            detectedObjectDistance = nil
            recentObjectDistances.removeAll(keepingCapacity: true)
            status = "The phone returned an unsupported depth format."
            return
        }

        let width = CVPixelBufferGetWidth(depthMap)
        let height = CVPixelBufferGetHeight(depthMap)
        let bytesPerRow = CVPixelBufferGetBytesPerRow(depthMap)
        let confidenceMap = depthData.confidenceMap
        if let confidenceMap {
            CVPixelBufferLockBaseAddress(confidenceMap, .readOnly)
        }
        defer {
            if let confidenceMap {
                CVPixelBufferUnlockBaseAddress(confidenceMap, .readOnly)
            }
        }

        let confidenceBase = confidenceMap.flatMap { CVPixelBufferGetBaseAddress($0) }
        let confidenceWidth = confidenceMap.map(CVPixelBufferGetWidth) ?? 0
        let confidenceHeight = confidenceMap.map(CVPixelBufferGetHeight) ?? 0
        let confidenceBytesPerRow = confidenceMap.map(CVPixelBufferGetBytesPerRow) ?? 0
        let startX = width * 35 / 100
        let endX = width * 65 / 100
        let startY = height * 30 / 100
        let endY = height * 70 / 100
        var samples: [Float] = []
        samples.reserveCapacity((endX - startX) * (endY - startY) / 2)

        for y in stride(from: startY, to: endY, by: 2) {
            for x in stride(from: startX, to: endX, by: 2) {
                if let confidenceBase {
                    let confidenceX = x * confidenceWidth / width
                    let confidenceY = y * confidenceHeight / height
                    let row = confidenceBase.advanced(by: confidenceY * confidenceBytesPerRow)
                    if row.load(fromByteOffset: confidenceX, as: UInt8.self) < ARConfidenceLevel.medium.rawValue {
                        continue
                    }
                }

                let row = baseAddress.advanced(by: y * bytesPerRow)
                let value = row.load(fromByteOffset: x * MemoryLayout<Float>.size, as: Float.self)
                if value.isFinite && value >= 0.2 && value <= 8 {
                    samples.append(value)
                }
            }
        }

        updateDetectedObjectDistance(
            depthBase: baseAddress,
            confidenceBase: confidenceBase,
            depthWidth: width,
            depthHeight: height,
            depthBytesPerRow: bytesPerRow,
            confidenceWidth: confidenceWidth,
            confidenceHeight: confidenceHeight,
            confidenceBytesPerRow: confidenceBytesPerRow
        )

        guard !samples.isEmpty else {
            recentDistances.removeAll(keepingCapacity: true)
            distance = nil
            recentObjectDistances.removeAll(keepingCapacity: true)
            detectedObjectDistance = nil
            status = "Depth is unavailable in the center viewing area."
            return
        }

        samples.sort()
        let spatialDistance = samples[samples.count / 5]
        recentDistances.append(spatialDistance)
        if recentDistances.count > 5 {
            recentDistances.removeFirst()
        }
        let measuredDistance = recentDistances.sorted()[recentDistances.count / 2]
        distance = measuredDistance

    }

    private func updateCameraImage(_ frame: ARFrame) {
        guard frame.timestamp - lastPreviewAt >= 1.0 / 15 else { return }
        lastPreviewAt = frame.timestamp

        let image = CIImage(cvPixelBuffer: frame.capturedImage).oriented(imageOrientation)
        guard let cgImage = imageContext.createCGImage(image, from: image.extent) else {
            return
        }
        cameraImage = UIImage(cgImage: cgImage)
    }

    private func loadObjectDetector() {
        guard let packageURL = Bundle.main.url(
            forResource: "yolo11n",
            withExtension: "mlpackage"
        ) else {
            status = "LiDAR active; bundled YOLO model is missing."
            return
        }

        visionQueue.async { [weak self] in
            do {
                let compiledURL = try MLModel.compileModel(at: packageURL)
                let configuration = MLModelConfiguration()
                configuration.computeUnits = .all
                let model = try MLModel(contentsOf: compiledURL, configuration: configuration)
                let visionModel = try VNCoreMLModel(for: model)
                let request = VNCoreMLRequest(model: visionModel)
                request.imageCropAndScaleOption = .scaleFit

                DispatchQueue.main.async {
                    self?.visionRequest = request
                    self?.status = "LiDAR and on-device object detection active."
                }
            } catch {
                DispatchQueue.main.async {
                    self?.status = "Could not load object model: \(error.localizedDescription)"
                }
            }
        }
    }

    private func detectObject(in frame: ARFrame) {
        guard
            let request = visionRequest,
            frame.timestamp - lastObjectRequestAt >= 0.35
        else {
            return
        }
        lastObjectRequestAt = frame.timestamp

        let pixelBuffer = frame.capturedImage
        let orientation = imageOrientation
        visionQueue.async { [weak self] in
            do {
                let handler = VNImageRequestHandler(
                    cvPixelBuffer: pixelBuffer,
                    orientation: orientation,
                    options: [:]
                )
                try handler.perform([request])
                let observations = (request.results as? [VNRecognizedObjectObservation]) ?? []
                let detections = observations.filter { observation in
                    guard let label = observation.labels.first else { return false }
                    return label.confidence >= 0.5 &&
                        observation.boundingBox.width > 0 &&
                        observation.boundingBox.height > 0
                }
                let best = detections
                    .filter { observation in
                        observation.boundingBox.midX >= 0.15 &&
                        observation.boundingBox.midX <= 0.85
                    }
                    .max { left, right in
                        (left.labels.first?.confidence ?? 0) <
                            (right.labels.first?.confidence ?? 0)
                    }
                let objectBoxes = detections.compactMap { observation -> DetectedObjectBox? in
                    guard let label = observation.labels.first else { return nil }
                    return DetectedObjectBox(
                        bounds: observation.boundingBox,
                        classIdentifier: label.identifier
                    )
                }

                DispatchQueue.main.async {
                    self?.objectBoxes = objectBoxes
                    self?.updateObjectCandidate(best)
                }
            } catch {
                DispatchQueue.main.async {
                    self?.objectBoxes = []
                    self?.updateObjectCandidate(nil)
                    self?.status = "Object detection error: \(error.localizedDescription)"
                }
            }
        }
    }

    private var imageOrientation: CGImagePropertyOrientation {
        let orientation = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }?
            .interfaceOrientation
        switch orientation {
        case .portrait: return .right
        case .portraitUpsideDown: return .left
        case .landscapeLeft: return .down
        case .landscapeRight: return .up
        default: return .right
        }
    }

    private func updateDetectedObjectDistance(
        depthBase: UnsafeMutableRawPointer,
        confidenceBase: UnsafeMutableRawPointer?,
        depthWidth: Int,
        depthHeight: Int,
        depthBytesPerRow: Int,
        confidenceWidth: Int,
        confidenceHeight: Int,
        confidenceBytesPerRow: Int
    ) {
        guard detectedObject != nil, let candidateBounds else {
            recentObjectDistances.removeAll(keepingCapacity: true)
            detectedObjectDistance = nil
            return
        }

        let depthBounds = depthBounds(
            forVisionBounds: candidateBounds,
            orientation: imageOrientation
        )
        let xStart = max(0, Int(depthBounds.minX * CGFloat(depthWidth)))
        let xEnd = min(depthWidth, Int(ceil(depthBounds.maxX * CGFloat(depthWidth))))
        let yStart = max(0, Int(depthBounds.minY * CGFloat(depthHeight)))
        let yEnd = min(depthHeight, Int(ceil(depthBounds.maxY * CGFloat(depthHeight))))
        guard xStart < xEnd, yStart < yEnd else {
            recentObjectDistances.removeAll(keepingCapacity: true)
            detectedObjectDistance = nil
            return
        }

        var samples: [Float] = []
        samples.reserveCapacity((xEnd - xStart) * (yEnd - yStart) / 4)
        for y in stride(from: yStart, to: yEnd, by: 2) {
            for x in stride(from: xStart, to: xEnd, by: 2) {
                if let confidenceBase {
                    let confidenceX = x * confidenceWidth / depthWidth
                    let confidenceY = y * confidenceHeight / depthHeight
                    let row = confidenceBase.advanced(by: confidenceY * confidenceBytesPerRow)
                    if row.load(fromByteOffset: confidenceX, as: UInt8.self) <
                        ARConfidenceLevel.medium.rawValue
                    {
                        continue
                    }
                }

                let row = depthBase.advanced(by: y * depthBytesPerRow)
                let value = row.load(
                    fromByteOffset: x * MemoryLayout<Float>.size,
                    as: Float.self
                )
                if value.isFinite && value >= 0.2 && value <= 8 {
                    samples.append(value)
                }
            }
        }

        guard samples.count >= 4 else {
            recentObjectDistances.removeAll(keepingCapacity: true)
            detectedObjectDistance = nil
            return
        }

        samples.sort()
        recentObjectDistances.append(samples[samples.count / 5])
        if recentObjectDistances.count > 5 {
            recentObjectDistances.removeFirst()
        }
        detectedObjectDistance =
            recentObjectDistances.sorted()[recentObjectDistances.count / 2]
    }

    private func depthBounds(
        forVisionBounds bounds: CGRect,
        orientation: CGImagePropertyOrientation
    ) -> CGRect {
        let topLeftBounds = CGRect(
            x: bounds.minX,
            y: 1 - bounds.maxY,
            width: bounds.width,
            height: bounds.height
        )
        let rawBounds: CGRect
        switch orientation {
        case .up:
            rawBounds = topLeftBounds
        case .down:
            rawBounds = CGRect(
                x: 1 - topLeftBounds.maxX,
                y: 1 - topLeftBounds.maxY,
                width: topLeftBounds.width,
                height: topLeftBounds.height
            )
        case .right:
            rawBounds = CGRect(
                x: topLeftBounds.minY,
                y: 1 - topLeftBounds.maxX,
                width: topLeftBounds.height,
                height: topLeftBounds.width
            )
        case .left:
            rawBounds = CGRect(
                x: 1 - topLeftBounds.maxY,
                y: topLeftBounds.minX,
                width: topLeftBounds.height,
                height: topLeftBounds.width
            )
        default:
            rawBounds = .zero
        }
        return rawBounds.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
    }

    private func updateObjectCandidate(_ observation: VNRecognizedObjectObservation?) {
        guard
            let observation,
            let label = observation.labels.first?.identifier
        else {
            candidateClass = nil
            candidateBounds = nil
            candidateFrames = 0
            detectedObject = nil
            detectedObjectDistance = nil
            recentObjectDistances.removeAll(keepingCapacity: true)
            return
        }

        let center = CGPoint(
            x: observation.boundingBox.midX,
            y: observation.boundingBox.midY
        )
        let sameCandidate =
            candidateClass == label &&
            hypot(center.x - candidateCenter.x, center.y - candidateCenter.y) <= 0.18
        if !sameCandidate {
            detectedObject = nil
            detectedObjectDistance = nil
            recentObjectDistances.removeAll(keepingCapacity: true)
        }
        candidateFrames = sameCandidate ? candidateFrames + 1 : 1
        candidateClass = label
        candidateBounds = observation.boundingBox
        candidateCenter = center

        if candidateFrames >= 3 {
            detectedObject = label
        }
    }
}

extension LiDARDepthModel: ARSessionDelegate {
    nonisolated func session(_ session: ARSession, didUpdate frame: ARFrame) {
        Task { @MainActor [weak self] in
            self?.updateDepth(frame)
        }
    }

    nonisolated func session(_ session: ARSession, didFailWithError error: Error) {
        Task { @MainActor [weak self] in
            self?.status = "ARKit error: \(error.localizedDescription)"
        }
    }
}
