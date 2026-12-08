import SwiftUI

struct WalkDetectionView: View {
    @StateObject private var depth = LiDARDepthModel()
    @StateObject private var voiceFind = VoiceFindController()
    @ObservedObject var spotify: SpotifyController

    var body: some View {
        GeometryReader { geometry in
            let eyeWidth = geometry.size.width / 2
            ZStack {
                Color.black

                HStack(spacing: 0) {
                    cameraEye(width: eyeWidth, height: geometry.size.height)
                    cameraEye(width: eyeWidth, height: geometry.size.height)
                }

                Rectangle()
                    .fill(.white.opacity(0.35))
                    .frame(width: 1)
                    .allowsHitTesting(false)
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
        }
        .ignoresSafeArea()
        .preferredColorScheme(.dark)
        .statusBarHidden(true)
        .onAppear {
            depth.start()
            updateSpotifyProximity()
            spotify.startMonitoring()
            Task { await voiceFind.startWakeWordListening() }
        }
        .onChange(of: depth.detectedObjectDistance) { _ in
            updateSpotifyProximity()
        }
        .onChange(of: depth.detectedObject) { _ in
            updateSpotifyProximity()
        }
        .onReceive(depth.$objectBoxes) { boxes in
            voiceFind.updateVisibleClasses(boxes.map(\.classIdentifier))
        }
        .onDisappear {
            Task { await spotify.stopMonitoring() }
            voiceFind.cancelListening()
            depth.stop()
        }
    }

    private func updateSpotifyProximity() {
        spotify.updateProximity(
            objectDistance: depth.detectedObjectDistance,
            hasDetectedObject: depth.detectedObject != nil
        )
    }

    private func cameraEye(width: CGFloat, height: CGFloat) -> some View {
        ZStack(alignment: .top) {
            Color.black

            if let cameraImage = depth.cameraImage {
                Image(uiImage: cameraImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: width, height: height)
                    .clipped()

                GeometryReader { proxy in
                    let targetBoxes = depth.objectBoxes.filter {
                        voiceFind.matchesTarget($0.classIdentifier)
                    }
                    ForEach(targetBoxes.indices, id: \.self) { index in
                        let detection = targetBoxes[index]
                        let box = boundingBoxFrame(
                            detection.bounds,
                            imageSize: cameraImage.size,
                            viewSize: proxy.size
                        )
                        RoundedRectangle(cornerRadius: 4)
                            .stroke(classColor(for: detection.classIdentifier), lineWidth: 5)
                            .shadow(color: .black.opacity(0.8), radius: 2)
                            .frame(width: box.width, height: box.height)
                            .position(x: box.midX, y: box.midY)
                    }
                }
                .allowsHitTesting(false)
                .accessibilityHidden(true)
            }

            VStack(spacing: 5) {
                if let distance = depth.distance {
                    Text(distance <= 2
                         ? String(format: "CLOSE SURFACE · %.1f m", distance)
                         : String(format: "SURFACE · %.1f m", distance))
                        .font(.system(size: 14, weight: .heavy, design: .rounded))
                        .monospacedDigit()
                        .padding(.horizontal, 10)
                        .padding(.vertical, 7)
                        .background(
                            (distance <= 2 ? Color.red : Color.black.opacity(0.7)),
                            in: Capsule()
                        )
                }

                if spotify.isConnected {
                    Text(spotify.status)
                        .font(.system(size: 9, weight: .semibold))
                        .lineLimit(1)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 5)
                        .background(.black.opacity(0.8), in: Capsule())
                }

                if voiceFind.isPreparing {
                    Text("PREPARING VOICE FIND")
                        .font(.system(size: 11, weight: .heavy, design: .rounded))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .background(.blue.opacity(0.9), in: Capsule())
                } else if voiceFind.isListeningForWakeWord {
                    EmptyView()
                } else if voiceFind.isListening {
                    Text("LISTENING · SAY AN OBJECT")
                        .font(.system(size: 11, weight: .heavy, design: .rounded))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .background(.blue.opacity(0.9), in: Capsule())
                } else if let targetClass = voiceFind.targetClass {
                    Text("FIND: \(targetClass.uppercased())")
                        .font(.system(size: 11, weight: .heavy, design: .rounded))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .background(.blue.opacity(0.9), in: Capsule())
                } else {
                    Text(voiceFind.status)
                        .font(.system(size: 10, weight: .semibold))
                        .lineLimit(2)
                        .multilineTextAlignment(.center)
                        .padding(6)
                        .background(.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 8))
                }

                if let status = visibleError {
                    Text(status)
                        .font(.system(size: 10, weight: .semibold))
                        .lineLimit(2)
                        .multilineTextAlignment(.center)
                        .padding(6)
                        .background(.black.opacity(0.8), in: RoundedRectangle(cornerRadius: 8))
                }
            }
            .foregroundStyle(.white)
            .padding(.top, 12)
            .padding(.horizontal, 4)
        }
        .frame(width: width, height: height)
        .clipped()
    }

    private func boundingBoxFrame(
        _ normalizedBox: CGRect,
        imageSize: CGSize,
        viewSize: CGSize
    ) -> CGRect {
        guard imageSize.width > 0, imageSize.height > 0 else { return .zero }

        let scale = max(
            viewSize.width / imageSize.width,
            viewSize.height / imageSize.height
        )
        let displayedWidth = imageSize.width * scale
        let displayedHeight = imageSize.height * scale
        let offsetX = (viewSize.width - displayedWidth) / 2
        let offsetY = (viewSize.height - displayedHeight) / 2

        return CGRect(
            x: offsetX + normalizedBox.minX * displayedWidth,
            y: offsetY + (1 - normalizedBox.maxY) * displayedHeight,
            width: normalizedBox.width * displayedWidth,
            height: normalizedBox.height * displayedHeight
        )
    }

    private func classColor(for identifier: String) -> Color {
        var hash: UInt64 = 14_695_981_039_346_656_037
        for byte in identifier.utf8 {
            hash = (hash ^ UInt64(byte)) &* 1_099_511_628_211
        }
        let hue = Double(hash % 360_000) / 360_000
        return Color(hue: hue, saturation: 1, brightness: 1)
    }

    private var visibleError: String? {
        let status = depth.status
        let lowercased = status.lowercased()
        guard
            !lowercased.contains("depth is unavailable in the center viewing area"),
            lowercased.contains("error") ||
            lowercased.contains("unavailable") ||
            lowercased.contains("missing") ||
            lowercased.contains("could not") ||
            lowercased.contains("unsupported")
        else {
            return nil
        }
        return status
    }
}
