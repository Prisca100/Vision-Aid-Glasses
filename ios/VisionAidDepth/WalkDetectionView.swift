import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

struct WalkDetectionView: View {
    @StateObject private var depth = LiDARDepthModel()
    @State private var audioPlayer: AVAudioPlayer?
    @State private var selectedAudioName = "No music selected"
    @State private var baseVolume: Double = 0.7
    @State private var showingMusicControls = false
    @State private var showingAudioPicker = false
    @State private var audioAccessURL: URL?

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

                HStack(spacing: 0) {
                    musicButton.frame(width: eyeWidth)
                    musicButton.frame(width: eyeWidth)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                .padding(.bottom, max(geometry.safeAreaInsets.bottom, 12) + 10)
            }
            .frame(width: geometry.size.width, height: geometry.size.height)
        }
        .ignoresSafeArea()
        .preferredColorScheme(.dark)
        .statusBarHidden(true)
        .onAppear(perform: depth.start)
        .sheet(isPresented: $showingMusicControls) {
            musicControls
                .fileImporter(
                    isPresented: $showingAudioPicker,
                    allowedContentTypes: [.audio],
                    allowsMultipleSelection: false,
                    onCompletion: loadAudio
                )
                .presentationDetents([.medium])
                .presentationDragIndicator(.visible)
        }
        .onChange(of: depth.distance) { _ in
            updateMusicVolume()
        }
        .onDisappear {
            audioPlayer?.stop()
            if let audioAccessURL {
                audioAccessURL.stopAccessingSecurityScopedResource()
            }
            depth.stop()
        }
    }

    private var musicButton: some View {
        Button {
            showingMusicControls = true
        } label: {
            Image(systemName: "music.note")
                .font(.system(size: 18, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 44, height: 44)
                .background(.black.opacity(0.7), in: Circle())
                .overlay {
                    Circle().stroke(.white.opacity(0.7), lineWidth: 1)
                }
        }
        .accessibilityLabel("Music controls")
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
                    ForEach(depth.objectBoxes.indices, id: \.self) { index in
                        let detection = depth.objectBoxes[index]
                        let box = boundingBoxFrame(
                            detection.bounds,
                            imageSize: cameraImage.size,
                            viewSize: proxy.size
                        )
                        RoundedRectangle(cornerRadius: 4)
                            .stroke(classColor(for: detection.classIdentifier), lineWidth: 3)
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

                if depth.detectedObject != nil {
                    Text("OBJECT DETECTED")
                        .font(.system(size: 12, weight: .bold, design: .rounded))
                        .padding(.horizontal, 9)
                        .padding(.vertical, 6)
                        .background(.black.opacity(0.7), in: Capsule())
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

    private var musicControls: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Music")
                .font(.title2.bold())

            Text(selectedAudioName)
                .lineLimit(1)

            HStack(spacing: 12) {
                Button("Choose music") {
                    showingAudioPicker = true
                }

                Button(audioPlayer?.isPlaying == true ? "Pause" : "Play") {
                    toggleMusic()
                }
                .disabled(audioPlayer == nil)
            }

            HStack {
                Text("Volume")
                Slider(value: $baseVolume, in: 0...1)
                    .onChange(of: baseVolume) { _ in
                        updateMusicVolume()
                    }
            }

            Text("LiDAR reports camera-to-surface distance, not a verified obstacle or safe path. Music drops sharply near surfaces.")
                .font(.footnote)
                .foregroundStyle(.secondary)
        }
        .padding(24)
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

    private func loadAudio(_ result: Result<[URL], Error>) {
        var temporaryAccessURL: URL?
        do {
            guard let url = try result.get().first else { return }
            let hasAccess = url.startAccessingSecurityScopedResource()
            if hasAccess {
                temporaryAccessURL = url
            }
            let player = try AVAudioPlayer(contentsOf: url)
            player.numberOfLoops = -1
            player.volume = Float(baseVolume)
            player.prepareToPlay()
            audioPlayer?.stop()
            audioPlayer = player
            if let audioAccessURL {
                audioAccessURL.stopAccessingSecurityScopedResource()
            }
            audioAccessURL = temporaryAccessURL
            temporaryAccessURL = nil
            selectedAudioName = url.lastPathComponent
        } catch {
            temporaryAccessURL?.stopAccessingSecurityScopedResource()
            depth.setStatus("Could not load music: \(error.localizedDescription)")
        }
    }

    private func toggleMusic() {
        guard let audioPlayer else { return }
        if audioPlayer.isPlaying {
            audioPlayer.pause()
        } else {
            audioPlayer.play()
            updateMusicVolume()
        }
    }

    private func updateMusicVolume() {
        let proximity = depth.distance.map {
            let distance = Double($0)
            if distance <= 2 {
                return max(0.01, distance / 2 * 0.02)
            }
            if distance <= 4 {
                return 0.02 + ((distance - 2) / 2) * 0.08
            }
            return min(1, 0.1 + ((distance - 4) / 1) * 0.9)
        } ?? 1
        audioPlayer?.volume = Float(baseVolume * proximity)
    }
}
