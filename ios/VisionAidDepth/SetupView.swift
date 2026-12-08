import SwiftUI

struct SetupView: View {
    @StateObject private var spotify = SpotifyController()
    @State private var spotifyClientID = ""

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Vision Aid")
                            .font(.largeTitle.bold())
                        Text("Set up the phone before placing it in the headset.")
                            .foregroundStyle(.secondary)
                    }

                    VStack(alignment: .leading, spacing: 14) {
                        Label("Optional: Spotify volume ducking", systemImage: "music.note")
                            .font(.title3.bold())
                        Text("Connect Spotify Premium before starting the camera. Play music in Spotify; Vision Aid lowers its volume only when an object is detected and LiDAR measures that object's bounding box at 2 metres or less.")
                            .foregroundStyle(.secondary)

                        if spotify.isConnected {
                            Text(spotify.status)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                            Button("Disconnect Spotify", role: .destructive) {
                                Task { await spotify.disconnect() }
                            }
                        } else {
                            TextField("Spotify Client ID", text: $spotifyClientID)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .textFieldStyle(.roundedBorder)

                            Button(spotify.isAuthorizing ? "Connecting..." : "Connect Spotify") {
                                Task { await spotify.connect(clientID: spotifyClientID) }
                            }
                            .buttonStyle(.bordered)
                            .disabled(
                                spotify.isAuthorizing ||
                                spotifyClientID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                            )

                            Text(spotify.status)
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                                .lineLimit(2)

                            Text("Spotify Dashboard settings: bundle ID org.visionaid.depth and redirect URI \(SpotifyController.redirectURI). Enter the Client ID only, never a Client Secret.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .textSelection(.enabled)
                        }
                    }
                    .padding(20)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(.white.opacity(0.06), in: RoundedRectangle(cornerRadius: 16))

                    NavigationLink {
                        WalkDetectionView(spotify: spotify)
                            .toolbar(.hidden, for: .navigationBar)
                    } label: {
                        Label("Start Camera", systemImage: "camera.fill")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 8)
                    }
                    .buttonStyle(.borderedProminent)

                    Text("Voice Find is active while the camera screen is open. Say your wake phrase, followed by an object name. Speech Recognition may use Apple services when on-device recognition is unavailable.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)

                    Text("LiDAR reports camera-to-surface distance, not a verified obstacle or safe path. This prototype is not a mobility aid.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .padding(24)
                .frame(maxWidth: 620)
                .frame(maxWidth: .infinity)
            }
            .background(Color.black.ignoresSafeArea())
            .navigationTitle("Setup")
            .navigationBarTitleDisplayMode(.inline)
        }
        .preferredColorScheme(.dark)
        .onAppear {
            spotifyClientID = spotify.configuredClientID
        }
    }
}
