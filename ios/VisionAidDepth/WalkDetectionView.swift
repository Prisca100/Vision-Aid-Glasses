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

            VStack(spacing: 16) {
                Text("Vision Aid Walk")
                    .font(.title2.bold())
                Text(depth.status)
                    .font(.callout)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal)

                Text(depth.distance.map { String(format: "Nearest surface: %.1f m", $0) }
                     ?? "Distance unavailable")
                    .font(.system(size: 28, weight: .bold, design: .rounded))
                    .monospacedDigit()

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
                    Text("Music lowers when a nearby surface appears in the center of view.")
                        .font(.footnote)
                }
                .padding()
                .background(.black.opacity(0.7), in: RoundedRectangle(cornerRadius: 16))

                Text("Depth is measured from the camera to visible surfaces. This prototype is not a mobility aid and cannot guarantee obstacle detection or safe navigation.")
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
                return max(0.1, distance / 2 * 0.2)
            }
            return min(1, 0.2 + ((distance - 2) / 2) * 0.8)
        } ?? 1
        audioPlayer?.volume = Float(baseVolume * proximity)
    }
}
