import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

struct WalkDetectionView: View {
    @StateObject private var depth = LiDARDepthModel()
    @State private var audioPlayer: AVAudioPlayer?
    @State private var selectedAudioName = "No music selected"
    @State private var baseVolume: Double = 0.7
    @State private var showingAudioPicker = false
    @State private var audioAccessURL: URL?

    var body: some View {
        ZStack {
            LiDARCameraView(model: depth)
                .ignoresSafeArea()

            VStack(spacing: 10) {
                if let distance = depth.distance, distance <= 2 {
                    Text(String(format: "CLOSE SURFACE  ·  %.1f m", distance))
                        .font(.system(size: 24, weight: .heavy, design: .rounded))
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 22)
                        .padding(.vertical, 14)
                        .background(.red.opacity(0.94), in: RoundedRectangle(cornerRadius: 14))
                        .overlay {
                            RoundedRectangle(cornerRadius: 14)
                                .stroke(.white, lineWidth: 3)
                        }
                        .accessibilityAddTraits(.isHeader)
                }

                Text(depth.distance.map {
                    String(format: "Surface ahead: %.1f m", $0)
                } ?? "Depth unavailable")
                    .font(.system(size: 20, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.black.opacity(0.8), in: Capsule())

                if let detectedObject = depth.detectedObject {
                    Text("IN FRONT: \(detectedObject.uppercased())")
                        .font(.system(size: 24, weight: .heavy, design: .rounded))
                        .padding(.horizontal, 18)
                        .padding(.vertical, 12)
                        .background(.blue.opacity(0.88), in: RoundedRectangle(cornerRadius: 12))
                        .overlay {
                            RoundedRectangle(cornerRadius: 12)
                                .stroke(.white, lineWidth: 2)
                        }
                }

                Text(depth.status)
                    .font(.footnote.weight(.semibold))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.black.opacity(0.72), in: RoundedRectangle(cornerRadius: 10))
            }
            .foregroundStyle(.white)
            .padding(.top, 60)
            .frame(maxHeight: .infinity, alignment: .top)
            .allowsHitTesting(false)

            VStack(spacing: 16) {
                Text("Vision Aid Walk")
                    .font(.title2.bold())

                VStack(alignment: .leading, spacing: 8) {
                    Text(selectedAudioName)
                        .lineLimit(1)
                    HStack {
                        Button(audioPlayer?.isPlaying == true ? "Pause music" : "Play music") {
                            toggleMusic()
                        }
                        .disabled(audioPlayer == nil)

                        Button("Choose music") {
                            showingAudioPicker = true
                        }
                    }

                    HStack {
                        Text("Volume")
                        Slider(value: $baseVolume, in: 0...1)
                            .onChange(of: baseVolume) { _ in
                                updateMusicVolume()
                            }
                    }
                    Text("At 2 m or closer, music drops to 2% or less of the selected level.")
                        .font(.footnote)
                }
                .padding()
                .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 16))

                Text("LiDAR measures camera-to-surface distance; it does not identify objects or guarantee what is in your walking path. This prototype is not a mobility aid.")
                    .font(.footnote)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)
            }
            .padding()
            .foregroundStyle(.white)
            .background(.black.opacity(0.55), in: RoundedRectangle(cornerRadius: 20))
            .padding()
            .frame(maxHeight: .infinity, alignment: .bottom)
        }
        .preferredColorScheme(.dark)
        .fileImporter(
            isPresented: $showingAudioPicker,
            allowedContentTypes: [.audio],
            allowsMultipleSelection: false,
            onCompletion: loadAudio
        )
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
