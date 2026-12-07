import ARKit
import AVFoundation
import Combine
import SceneKit
import SwiftUI

@MainActor
final class LiDARDepthModel: ObservableObject {
    @Published private(set) var distance: Float?
    @Published private(set) var status = "Starting depth camera..."

    private weak var sceneView: ARSCNView?
    private var lastAnnouncementAt = Date.distantPast
    private var lastAnnouncementBand: Int?
    private var recentDistances: [Float] = []
    private let synthesizer = AVSpeechSynthesizer()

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
    }

    func stop() {
        sceneView?.session.pause()
    }

    func setStatus(_ message: String) {
        status = message
    }

    private func updateDepth(_ frame: ARFrame) {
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
        status = "LiDAR depth active. Nearest center-region surface estimate."
        announceIfNeeded(measuredDistance)
    }

    private func announceIfNeeded(_ measuredDistance: Float) {
        guard measuredDistance <= 3 else {
            lastAnnouncementBand = nil
            return
        }

        let band = Int(measuredDistance.rounded())
        let now = Date()
        guard band != lastAnnouncementBand, now.timeIntervalSince(lastAnnouncementAt) >= 4 else {
            return
        }

        lastAnnouncementBand = band
        lastAnnouncementAt = now
        let utterance = AVSpeechUtterance(
            string: String(format: "Surface about %.1f meters away", measuredDistance)
        )
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate
        synthesizer.speak(utterance)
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
