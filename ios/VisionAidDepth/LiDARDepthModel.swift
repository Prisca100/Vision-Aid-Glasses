import ARKit
import Combine
import CoreML
import ImageIO
import SceneKit
import SwiftUI
import UIKit
import Vision

@MainActor
final class LiDARDepthModel: ObservableObject {
    @Published private(set) var distance: Float?
    @Published private(set) var detectedObject: String?
    @Published private(set) var status = "Starting depth camera..."

    private weak var sceneView: ARSCNView?
    private var recentDistances: [Float] = []
    private let visionQueue = DispatchQueue(
        label: "org.visionaid.depth.object-detection",
        qos: .userInitiated
    )
    private var visionRequest: VNCoreMLRequest?
    private var lastObjectRequestAt = -Double.infinity
    private var candidateClass: String?
    private var candidateCenter = CGPoint.zero
    private var candidateFrames = 0

    func attach(to view: ARSCNView) {
        guard sceneView !== view else { return }
        sceneView = view
        view.delegate = nil
        view.session.delegate = self
        view.automaticallyUpdatesLighting = false

        guard ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) else {
            status = "LiDAR scene depth is unavailable on this iPhone."
            return
        }
        let configuration = ARWorldTrackingConfiguration()
        configuration.frameSemantics.insert(.sceneDepth)
        view.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
        status = "LiDAR depth active. Camera and depth are processed on this device."
        loadObjectDetector()
    }

    func stop() {
        sceneView?.session.pause()
    }

    func setStatus(_ message: String) {
        status = message
    }

    private func updateDepth(_ frame: ARFrame) {
        detectObject(in: frame)

        guard let depthData = frame.sceneDepth else {
            distance = nil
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
                if let confidenceMap, let confidenceBase {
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

        guard !samples.isEmpty else {
            recentDistances.removeAll(keepingCapacity: true)
            distance = nil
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
                let best = observations
                    .filter { observation in
                        guard let label = observation.labels.first else { return false }
                        return label.confidence >= 0.65 &&
                            observation.boundingBox.midX >= 0.15 &&
                            observation.boundingBox.midX <= 0.85
                    }
                    .max { left, right in
                        (left.labels.first?.confidence ?? 0) <
                            (right.labels.first?.confidence ?? 0)
                    }

                DispatchQueue.main.async {
                    self?.updateObjectCandidate(best)
                }
            } catch {
                DispatchQueue.main.async {
                    self?.status = "Object detection error: \(error.localizedDescription)"
                }
            }
        }
    }

    private var imageOrientation: CGImagePropertyOrientation {
        switch sceneView?.window?.windowScene?.interfaceOrientation {
        case .portrait: return .right
        case .portraitUpsideDown: return .left
        case .landscapeLeft: return .up
        case .landscapeRight: return .down
        default: return .right
        }
    }

    private func updateObjectCandidate(_ observation: VNRecognizedObjectObservation?) {
        guard
            let observation,
            let label = observation.labels.first?.identifier
        else {
            candidateClass = nil
            candidateFrames = 0
            detectedObject = nil
            return
        }

        let center = CGPoint(
            x: observation.boundingBox.midX,
            y: observation.boundingBox.midY
        )
        let sameCandidate =
            candidateClass == label &&
            hypot(center.x - candidateCenter.x, center.y - candidateCenter.y) <= 0.18
        candidateFrames = sameCandidate ? candidateFrames + 1 : 1
        candidateClass = label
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

struct LiDARCameraView: UIViewRepresentable {
    @ObservedObject var model: LiDARDepthModel

    func makeUIView(context: Context) -> ARSCNView {
        let view = ARSCNView(frame: .zero)
        view.scene = SCNScene()
        model.attach(to: view)
        return view
    }

    func updateUIView(_ uiView: ARSCNView, context: Context) {
        model.attach(to: uiView)
    }
}
