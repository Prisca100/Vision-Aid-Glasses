import AuthenticationServices
import Combine
import CryptoKit
import Foundation
import Security
import UIKit

@MainActor
final class SpotifyController: NSObject, ObservableObject, ASWebAuthenticationPresentationContextProviding {
    static let redirectURI = "visionaid-depth-login://callback"

    @Published private(set) var configuredClientID: String
    @Published private(set) var status = "Spotify is not connected."
    @Published private(set) var currentTrack: String?
    @Published private(set) var isConnected = false
    @Published private(set) var isAuthorizing = false
    @Published private(set) var isDucking = false

    private let clientIDStorageKey = "spotifyClientID"
    private var refreshToken: String?
    private var accessToken: String?
    private var accessTokenExpiresAt: Date?
    private var authenticationSession: ASWebAuthenticationSession?
    private var pollingTask: Task<Void, Never>?
    private var detectedObjectDistance: Float?
    private var hasNearbyDetectedObject = false
    private var controlledDeviceID: String?
    private var originalVolume: Int?
    private var lastAppliedVolume: Int?
    private var lastVolumeCommandAt: Date?

    override init() {
        configuredClientID = UserDefaults.standard.string(forKey: "spotifyClientID") ?? ""
        super.init()

        do {
            refreshToken = try SpotifyTokenStore.load()
            isConnected = refreshToken != nil
            if isConnected {
                status = "Spotify connected. Start playback in Spotify."
            }
        } catch {
            status = "Could not load Spotify authorization: \(error.localizedDescription)"
        }
    }

    func connect(clientID: String) async {
        guard !isAuthorizing else { return }
        let clientID = clientID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clientID.isEmpty else {
            status = "Enter your Spotify Client ID first."
            return
        }

        configuredClientID = clientID
        UserDefaults.standard.set(clientID, forKey: clientIDStorageKey)
        isAuthorizing = true
        defer { isAuthorizing = false }

        do {
            let verifier = try Self.randomURLSafeString(byteCount: 32)
            let state = try Self.randomURLSafeString(byteCount: 16)
            let challenge = Self.base64URL(
                Data(SHA256.hash(data: Data(verifier.utf8)))
            )
            let authorizationURL = try Self.authorizationURL(
                clientID: clientID,
                state: state,
                challenge: challenge
            )
            let callbackURL = try await beginAuthentication(at: authorizationURL)
            let callback = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)
            let queryItems = callback.flatMap { $0.queryItems } ?? []
            var parameters: [String: String] = [:]
            for item in queryItems {
                if let value = item.value {
                    parameters[item.name] = value
                }
            }

            if let error = parameters["error"] {
                throw SpotifyControllerError.authorizationDenied(error)
            }
            guard parameters["state"] == state, let code = parameters["code"] else {
                throw SpotifyControllerError.invalidAuthorizationResponse
            }

            let tokens = try await requestTokens([
                "grant_type": "authorization_code",
                "client_id": clientID,
                "code": code,
                "redirect_uri": Self.redirectURI,
                "code_verifier": verifier
            ])
            guard let refreshToken = tokens.refreshToken else {
                throw SpotifyControllerError.missingRefreshToken
            }
            try SpotifyTokenStore.save(refreshToken)
            self.refreshToken = refreshToken
            accessToken = tokens.accessToken
            accessTokenExpiresAt = Date().addingTimeInterval(tokens.expiresIn)
            isConnected = true
            status = "Spotify connected. Start playback in Spotify."
        } catch {
            status = "Spotify sign-in failed: \(error.localizedDescription)"
        }
    }

    func startMonitoring() {
        guard isConnected, pollingTask == nil else { return }
        pollingTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                await self.pollPlayback()
                do {
                    try await Task.sleep(nanoseconds: 3_000_000_000)
                } catch {
                    return
                }
            }
        }
    }

    func stopMonitoring() async {
        let task = pollingTask
        pollingTask = nil
        detectedObjectDistance = nil
        hasNearbyDetectedObject = false
        task?.cancel()
        await task?.value

        guard isConnected else { return }
        do {
            try await restoreVolume()
        } catch {
            status = "Could not restore Spotify volume: \(error.localizedDescription)"
        }
    }

    func updateProximity(objectDistance: Float?, hasDetectedObject: Bool) {
        detectedObjectDistance = objectDistance
        hasNearbyDetectedObject = hasDetectedObject
    }

    func disconnect() async {
        await stopMonitoring()
        do {
            try SpotifyTokenStore.delete()
            refreshToken = nil
            accessToken = nil
            accessTokenExpiresAt = nil
            isConnected = false
            currentTrack = nil
            status = "Spotify disconnected."
        } catch {
            status = "Could not disconnect Spotify: \(error.localizedDescription)"
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }?
            .windows.first { $0.isKeyWindow } ?? UIWindow()
    }

    private func beginAuthentication(at url: URL) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(
                url: url,
                callbackURLScheme: "visionaid-depth-login"
            ) { [weak self] callbackURL, error in
                Task { @MainActor in
                    self?.authenticationSession = nil
                    if let error {
                        continuation.resume(throwing: error)
                    } else if let callbackURL {
                        continuation.resume(returning: callbackURL)
                    } else {
                        continuation.resume(
                            throwing: SpotifyControllerError.invalidAuthorizationResponse
                        )
                    }
                }
            }
            session.presentationContextProvider = self
            authenticationSession = session
            if !session.start() {
                authenticationSession = nil
                continuation.resume(throwing: SpotifyControllerError.authenticationUnavailable)
            }
        }
    }

    private static func authorizationURL(
        clientID: String,
        state: String,
        challenge: String
    ) throws -> URL {
        guard
            var components = URLComponents(string: "https://accounts.spotify.com/authorize")
        else {
            throw SpotifyControllerError.invalidRequest
        }
        components.queryItems = [
            URLQueryItem(name: "client_id", value: clientID),
            URLQueryItem(name: "response_type", value: "code"),
            URLQueryItem(name: "redirect_uri", value: redirectURI),
            URLQueryItem(
                name: "scope",
                value: "user-read-playback-state user-modify-playback-state"
            ),
            URLQueryItem(name: "state", value: state),
            URLQueryItem(name: "code_challenge_method", value: "S256"),
            URLQueryItem(name: "code_challenge", value: challenge)
        ]
        guard let url = components.url else {
            throw SpotifyControllerError.invalidRequest
        }
        return url
    }

    private static func randomURLSafeString(byteCount: Int) throws -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
            throw SpotifyControllerError.secureRandomUnavailable
        }
        return base64URL(Data(bytes))
    }

    private static func base64URL<D: DataProtocol>(_ data: D) -> String {
        Data(data)
            .base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    private func requestTokens(_ parameters: [String: String]) async throws -> SpotifyTokens {
        guard let url = URL(string: "https://accounts.spotify.com/api/token") else {
            throw SpotifyControllerError.invalidRequest
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue(
            "application/x-www-form-urlencoded",
            forHTTPHeaderField: "Content-Type"
        )
        request.httpBody = try Self.formBody(parameters)

        let (data, response) = try await URLSession.shared.data(for: request)
        guard let response = response as? HTTPURLResponse else {
            throw SpotifyControllerError.invalidResponse
        }
        guard response.statusCode == 200 else {
            let decoder = JSONDecoder()
            decoder.keyDecodingStrategy = .convertFromSnakeCase
            let oauthError = try? decoder.decode(SpotifyOAuthError.self, from: data)
            let message = oauthError?.errorDescription
            throw SpotifyControllerError.requestFailed(
                response.statusCode,
                message ?? "Spotify token request failed."
            )
        }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(SpotifyTokens.self, from: data)
    }

    private static func formBody(_ parameters: [String: String]) throws -> Data {
        var components = URLComponents()
        components.queryItems = parameters.map {
            URLQueryItem(name: $0.key, value: $0.value)
        }
        guard let query = components.percentEncodedQuery, let data = query.data(using: .utf8) else {
            throw SpotifyControllerError.invalidRequest
        }
        return data
    }

    private func accessTokenForRequest() async throws -> String {
        if
            let accessToken,
            let accessTokenExpiresAt,
            accessTokenExpiresAt.timeIntervalSinceNow > 30
        {
            return accessToken
        }
        guard let storedRefreshToken = refreshToken, !configuredClientID.isEmpty else {
            throw SpotifyControllerError.notConnected
        }
        let tokens = try await requestTokens([
            "grant_type": "refresh_token",
            "refresh_token": storedRefreshToken,
            "client_id": configuredClientID
        ])
        accessToken = tokens.accessToken
        accessTokenExpiresAt = Date().addingTimeInterval(tokens.expiresIn)
        if let updatedRefreshToken = tokens.refreshToken {
            try SpotifyTokenStore.save(updatedRefreshToken)
            refreshToken = updatedRefreshToken
        }
        return tokens.accessToken
    }

    private func authorizedRequest(url: URL, method: String) async throws -> (Data, Int) {
        var token = try await accessTokenForRequest()
        var (data, response) = try await sendAuthorizedRequest(url: url, method: method, token: token)
        if response == 401 {
            accessToken = nil
            accessTokenExpiresAt = nil
            token = try await accessTokenForRequest()
            (data, response) = try await sendAuthorizedRequest(url: url, method: method, token: token)
        }
        guard (200..<300).contains(response) || response == 204 else {
            throw SpotifyControllerError.requestFailed(
                response,
                response == 403
                    ? "Spotify denied this operation. Check Premium and the granted permissions."
                    : "Spotify API request failed."
            )
        }
        return (data, response)
    }

    private func sendAuthorizedRequest(
        url: URL,
        method: String,
        token: String
    ) async throws -> (Data, Int) {
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let response = response as? HTTPURLResponse else {
            throw SpotifyControllerError.invalidResponse
        }
        return (data, response.statusCode)
    }

    private func fetchPlayback() async throws -> SpotifyPlayback? {
        guard let url = URL(string: "https://api.spotify.com/v1/me/player") else {
            throw SpotifyControllerError.invalidRequest
        }
        let (data, statusCode) = try await authorizedRequest(url: url, method: "GET")
        guard statusCode != 204 else { return nil }
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(SpotifyPlayback.self, from: data)
    }

    private func setVolume(_ volume: Int, deviceID: String) async throws {
        guard var components = URLComponents(string: "https://api.spotify.com/v1/me/player/volume") else {
            throw SpotifyControllerError.invalidRequest
        }
        components.queryItems = [
            URLQueryItem(name: "volume_percent", value: String(volume)),
            URLQueryItem(name: "device_id", value: deviceID)
        ]
        guard let url = components.url else {
            throw SpotifyControllerError.invalidRequest
        }
        _ = try await authorizedRequest(url: url, method: "PUT")
    }

    private func pollPlayback() async {
        guard isConnected, pollingTask != nil else { return }
        do {
            guard let playback = try await fetchPlayback() else {
                guard !Task.isCancelled, pollingTask != nil else { return }
                try await restoreVolume()
                currentTrack = nil
                status = "Spotify connected; no active playback."
                return
            }
            guard !Task.isCancelled, pollingTask != nil else { return }
            currentTrack = playback.item?.displayName

            guard playback.isPlaying else {
                try await restoreVolume(
                    currentDeviceID: playback.device?.id,
                    currentVolume: playback.device?.volumePercent
                )
                status = "Spotify is paused."
                return
            }

            guard
                let device = playback.device,
                device.supportsVolume,
                let deviceID = device.id,
                let currentVolume = device.volumePercent
            else {
                try await restoreVolume()
                status = "Spotify is playing, but its active device cannot be volume-controlled."
                return
            }

            guard !Task.isCancelled, pollingTask != nil else { return }
            try await applyDistanceVolume(
                currentVolume: currentVolume,
                deviceID: deviceID
            )
            status = isDucking
                ? "Spotify volume is reduced for a nearby detected object."
                : "Spotify playback detected; waiting for an object within 2 m."
        } catch {
            guard !Task.isCancelled else { return }
            status = "Spotify: \(error.localizedDescription)"
        }
    }

    private func applyDistanceVolume(currentVolume: Int, deviceID: String) async throws {
        if controlledDeviceID != deviceID {
            try await restoreVolume()
            controlledDeviceID = deviceID
            originalVolume = currentVolume
            lastAppliedVolume = currentVolume
            lastVolumeCommandAt = nil
        }
        guard self.originalVolume != nil else { return }

        if let lastAppliedVolume, currentVolume != lastAppliedVolume {
            let commandIsPending = lastVolumeCommandAt.map {
                Date().timeIntervalSince($0) < 5
            } ?? false
            if !commandIsPending {
                self.originalVolume = currentVolume
            }
        } else if currentVolume == lastAppliedVolume {
            lastVolumeCommandAt = nil
        }

        let baseline = self.originalVolume ?? currentVolume
        let targetVolume = Int((Double(baseline) * attenuationFactor).rounded())
        if targetVolume != currentVolume {
            let matchingCommandIsPending =
                lastAppliedVolume == targetVolume &&
                (lastVolumeCommandAt.map { Date().timeIntervalSince($0) < 5 } ?? false)
            if !matchingCommandIsPending {
                try await setVolume(targetVolume, deviceID: deviceID)
                lastAppliedVolume = targetVolume
                lastVolumeCommandAt = Date()
            }
        } else {
            lastAppliedVolume = targetVolume
            lastVolumeCommandAt = nil
        }
        isDucking = targetVolume < baseline
    }

    private var attenuationFactor: Double {
        guard
            hasNearbyDetectedObject,
            let detectedObjectDistance,
            detectedObjectDistance <= 2
        else {
            return 1
        }
        let metres = Double(detectedObjectDistance)
        return max(0.01, metres / 2 * 0.02)
    }

    private func restoreVolume(
        currentDeviceID: String? = nil,
        currentVolume: Int? = nil
    ) async throws {
        guard
            let deviceID = controlledDeviceID,
            let baseline = originalVolume,
            let lastAppliedVolume
        else {
            clearVolumeState()
            return
        }

        let commandIsPending = lastVolumeCommandAt.map {
            Date().timeIntervalSince($0) < 5
        } ?? false
        if
            currentDeviceID == deviceID,
            let currentVolume,
            currentVolume != lastAppliedVolume,
            !commandIsPending
        {
            originalVolume = currentVolume
            clearVolumeState()
            return
        }

        if baseline != lastAppliedVolume {
            try await setVolume(baseline, deviceID: deviceID)
        }
        clearVolumeState()
    }

    private func clearVolumeState() {
        controlledDeviceID = nil
        originalVolume = nil
        lastAppliedVolume = nil
        lastVolumeCommandAt = nil
        isDucking = false
    }
}

private struct SpotifyPlayback: Decodable {
    let isPlaying: Bool
    let item: SpotifyPlaybackItem?
    let device: SpotifyPlaybackDevice?
}

private struct SpotifyPlaybackItem: Decodable {
    let name: String
    let artists: [SpotifyArtist]?

    var displayName: String {
        let artistNames = artists?.map(\.name).joined(separator: ", ")
        return [name, artistNames].compactMap { $0 }.joined(separator: " — ")
    }
}

private struct SpotifyArtist: Decodable {
    let name: String
}

private struct SpotifyPlaybackDevice: Decodable {
    let id: String?
    let volumePercent: Int?
    let supportsVolume: Bool
}

private struct SpotifyTokens: Decodable {
    let accessToken: String
    let expiresIn: TimeInterval
    let refreshToken: String?
}

private struct SpotifyOAuthError: Decodable {
    let errorDescription: String?
}

private enum SpotifyControllerError: LocalizedError {
    case authorizationDenied(String)
    case authenticationUnavailable
    case invalidAuthorizationResponse
    case invalidRequest
    case invalidResponse
    case missingRefreshToken
    case notConnected
    case requestFailed(Int, String)
    case secureRandomUnavailable
    case storageFailed(OSStatus, String)

    var errorDescription: String? {
        switch self {
        case .authorizationDenied(let reason):
            return "Authorization was denied (\(reason))."
        case .authenticationUnavailable:
            return "The sign-in window could not be opened."
        case .invalidAuthorizationResponse:
            return "Spotify returned an invalid sign-in response."
        case .invalidRequest:
            return "The Spotify request could not be created."
        case .invalidResponse:
            return "Spotify returned an invalid response."
        case .missingRefreshToken:
            return "Spotify did not return a refresh token. Please sign in again."
        case .notConnected:
            return "Connect Spotify to continue."
        case .requestFailed(let statusCode, let message):
            return "\(message) (HTTP \(statusCode))."
        case .secureRandomUnavailable:
            return "A secure sign-in challenge could not be generated."
        case .storageFailed(let statusCode, let message):
            return "\(message) (Keychain status \(statusCode))."
        }
    }
}

private enum SpotifyTokenStore {
    private static let service = "org.visionaid.depth.spotify"
    private static let account = "refresh-token"

    static func load() throws -> String? {
        var query = baseQuery
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne

        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data,
              let token = String(data: data, encoding: .utf8)
        else {
            throw SpotifyControllerError.storageFailed(
                status,
                "Could not read the Spotify refresh token from Keychain."
            )
        }
        return token
    }

    static func save(_ token: String) throws {
        let attributes: [String: Any] = [
            kSecValueData as String: Data(token.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let updateStatus = SecItemUpdate(baseQuery as CFDictionary, attributes as CFDictionary)
        if updateStatus == errSecItemNotFound {
            var item = baseQuery
            attributes.forEach { item[$0.key] = $0.value }
            let addStatus = SecItemAdd(item as CFDictionary, nil)
            guard addStatus == errSecSuccess else {
                throw SpotifyControllerError.storageFailed(
                    addStatus,
                    "Could not save the Spotify refresh token to Keychain."
                )
            }
        } else if updateStatus != errSecSuccess {
            throw SpotifyControllerError.storageFailed(
                updateStatus,
                "Could not update the Spotify refresh token in Keychain."
            )
        }
    }

    static func delete() throws {
        let status = SecItemDelete(baseQuery as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw SpotifyControllerError.storageFailed(
                status,
                "Could not remove the Spotify refresh token from Keychain."
            )
        }
    }

    private static var baseQuery: [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
    }
}
