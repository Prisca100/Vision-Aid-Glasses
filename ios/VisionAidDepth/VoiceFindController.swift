import AVFoundation
import Combine
import Foundation
import Speech

@MainActor
final class VoiceFindController: NSObject, ObservableObject, AVSpeechSynthesizerDelegate {
    @Published private(set) var targetClass: String?
    @Published private(set) var status = "Voice Find is starting."
    @Published private(set) var isListening = false
    @Published private(set) var isPreparing = false
    @Published private(set) var isListeningForWakeWord = false

    private let recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))
    private let audioEngine = AVAudioEngine()
    private let synthesizer = AVSpeechSynthesizer()
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var timeoutTask: Task<Void, Never>?
    private var restartTask: Task<Void, Never>?
    private var wakeCandidateTask: Task<Void, Never>?
    private var pendingWakeTranscript: String?
    private var commandCandidateTask: Task<Void, Never>?
    private var pendingCommandTranscript: String?
    private var listeningMode: ListeningMode?
    private var speechCompletion: (() -> Void)?
    private var wakeWordEnabled = false
    private var hasInputTap = false
    private var targetFrames = 0
    private var announcedTarget: String?
    private var requestGeneration = 0

    private enum ListeningMode: Equatable {
        case wakeWord
        case command
    }

    private static let supportedClasses: Set<String> = [
        "person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck",
        "boat", "traffic light", "fire hydrant", "stop sign", "parking meter", "bench",
        "bird", "cat", "dog", "horse", "sheep", "cow", "elephant", "bear", "zebra",
        "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
        "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove",
        "skateboard", "surfboard", "tennis racket", "bottle", "wine glass", "cup",
        "fork", "knife", "spoon", "bowl", "banana", "apple", "sandwich", "orange",
        "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
        "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse",
        "remote", "keyboard", "cell phone", "microwave", "oven", "toaster", "sink",
        "refrigerator", "book", "clock", "vase", "scissors", "teddy bear", "hair drier",
        "toothbrush"
    ]

    private static let aliases = [
        "phone": "cell phone",
        "mobile": "cell phone",
        "mobile phone": "cell phone",
        "cellphone": "cell phone",
        "smartphone": "cell phone",
        "iphone": "cell phone",
        "tv remote": "remote",
        "remote control": "remote",
        "television": "tv",
        "sofa": "couch",
        "table": "dining table",
        "plant": "potted plant",
        "fridge": "refrigerator",
        "hair dryer": "hair drier",
        "hairdryer": "hair drier",
        "mug": "cup",
        "water bottle": "bottle",
        "purse": "handbag",
        "bike": "bicycle",
        "motorbike": "motorcycle",
        "plane": "airplane",
        "doughnut": "donut",
        "ball": "sports ball",
        "computer mouse": "mouse",
        "people": "person",
        "knives": "knife"
    ]

    private static let fillerWords = Set(
        "a am an any are at can could do find for get give have help hey hi i im is it know locate look looking m me my need okay ok our please search see show some that the there to us want we where wheres will would you your s"
            .split(separator: " ")
            .map(String.init)
    )

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func startWakeWordListening() async {
        guard !isListening, !isPreparing, !wakeWordEnabled else { return }
        requestGeneration += 1
        let generation = requestGeneration
        isPreparing = true
        defer {
            if generation == requestGeneration {
                isPreparing = false
            }
        }
        guard let recognizer, recognizer.isAvailable else {
            status = "Speech recognition is unavailable on this iPhone."
            speak(status, onFinish: nil)
            return
        }

        status = "Requesting microphone and Speech Recognition access..."
        let authorization: SFSpeechRecognizerAuthorizationStatus =
            await withCheckedContinuation { continuation in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
        guard generation == requestGeneration else { return }
        guard authorization == .authorized else {
            status = "Allow Speech Recognition in Settings to use Voice Find."
            speak(status, onFinish: nil)
            return
        }

        let microphoneGranted: Bool = await withCheckedContinuation { continuation in
            AVAudioSession.sharedInstance().requestRecordPermission {
                continuation.resume(returning: $0)
            }
        }
        guard generation == requestGeneration else { return }
        guard microphoneGranted else {
            status = "Allow microphone access in Settings to use Voice Find."
            speak(status, onFinish: nil)
            return
        }

        wakeWordEnabled = true
        do {
            try beginRecognition(using: recognizer, mode: .wakeWord)
        } catch {
            wakeWordEnabled = false
            status = "Could not start Voice Find: \(error.localizedDescription)"
            speak(status, onFinish: nil)
        }
    }

    func cancelListening() {
        requestGeneration += 1
        wakeWordEnabled = false
        isPreparing = false
        restartTask?.cancel()
        restartTask = nil
        timeoutTask?.cancel()
        timeoutTask = nil
        synthesizer.stopSpeaking(at: .immediate)
        speechCompletion = nil
        stopCapture()
    }

    func matchesTarget(_ classIdentifier: String) -> Bool {
        guard let targetClass else { return false }
        return Self.normalized(classIdentifier) == Self.normalized(targetClass)
    }

    func updateVisibleClasses(_ classIdentifiers: [String]) {
        guard let targetClass else {
            targetFrames = 0
            return
        }
        guard classIdentifiers.contains(where: matchesTarget) else {
            targetFrames = 0
            return
        }

        targetFrames += 1
        guard targetFrames >= 3, announcedTarget != targetClass else { return }
        announcedTarget = targetClass
        status = "I see the \(targetClass). Its box is highlighted."
        speakAndResumeWakeWord(status)
    }

    private func beginRecognition(
        using recognizer: SFSpeechRecognizer,
        mode: ListeningMode
    ) throws {
        let audioSession = AVAudioSession.sharedInstance()
        try audioSession.setCategory(
            .playAndRecord,
            mode: .measurement,
            options: [.defaultToSpeaker, .mixWithOthers]
        )
        try audioSession.setActive(true)

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        recognitionRequest = request

        let input = audioEngine.inputNode
        input.installTap(onBus: 0, bufferSize: 1_024, format: input.outputFormat(forBus: 0)) {
            buffer, _ in
            request.append(buffer)
        }
        hasInputTap = true
        audioEngine.prepare()
        try audioEngine.start()
        isListening = true
        listeningMode = mode
        isListeningForWakeWord = mode == .wakeWord
        status = mode == .wakeWord
            ? "Listening for the wake phrase."
            : "Listening for an object name."

        recognitionTask = recognizer.recognitionTask(with: request) { [weak self] result, error in
            guard result != nil || error != nil else { return }
            Task { @MainActor [weak self] in
                guard let self, self.isListening else { return }
                if let result {
                    let transcript = result.bestTranscription.formattedString
                    switch mode {
                    case .wakeWord:
                        if result.isFinal {
                            self.wakeCandidateTask?.cancel()
                            self.wakeCandidateTask = nil
                            self.handleWakeWordTranscript(transcript)
                        } else {
                            self.observeWakeWordTranscript(transcript)
                        }
                    case .command:
                        if result.isFinal {
                            self.commandCandidateTask?.cancel()
                            self.commandCandidateTask = nil
                            self.finishCommand(transcript)
                        } else {
                            self.observeCommandTranscript(transcript)
                        }
                    }
                } else if let error {
                    self.stopCapture()
                    self.status = "Speech recognition stopped: \(error.localizedDescription)"
                    self.scheduleWakeWordRestart(after: 2)
                }
            }
        }

        let timeoutSeconds: UInt64 = mode == .wakeWord ? 45 : 12
        timeoutTask = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: timeoutSeconds * 1_000_000_000)
            } catch {
                return
            }
            guard let self, self.isListening else { return }
            self.stopCapture()
            if mode == .wakeWord {
                self.status = "Restarting voice listening."
                self.scheduleWakeWordRestart()
            } else {
                self.status = "I didn't hear an object name."
                self.speakAndResumeWakeWord("I didn't hear an object name. Try again.")
            }
        }
    }

    private func handleWakeWordTranscript(_ transcript: String) {
        guard let command = Self.commandAfterWakeWord(in: transcript) else {
            stopCapture()
            status = "Listening for the wake phrase."
            scheduleWakeWordRestart()
            return
        }

        stopCapture()
        if command.isEmpty {
            status = "Wake phrase heard. Listening for an object."
            speak("What should I find?") { [weak self] in
                self?.beginCommandListening()
            }
        } else {
            processCommand(command)
        }
    }

    private func observeWakeWordTranscript(_ transcript: String) {
        guard Self.commandAfterWakeWord(in: transcript) != nil else { return }
        pendingWakeTranscript = transcript
        wakeCandidateTask?.cancel()
        wakeCandidateTask = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: 1_200_000_000)
            } catch {
                return
            }
            guard
                let self,
                self.isListening,
                self.listeningMode == .wakeWord,
                let transcript = self.pendingWakeTranscript
            else {
                return
            }
            self.wakeCandidateTask = nil
            self.pendingWakeTranscript = nil
            self.handleWakeWordTranscript(transcript)
        }
    }

    private func observeCommandTranscript(_ transcript: String) {
        guard
            Self.targetClass(in: transcript) != nil ||
            Self.isShowAllCommand(transcript)
        else {
            return
        }
        pendingCommandTranscript = transcript
        commandCandidateTask?.cancel()
        commandCandidateTask = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: 900_000_000)
            } catch {
                return
            }
            guard
                let self,
                self.isListening,
                self.listeningMode == .command,
                let transcript = self.pendingCommandTranscript
            else {
                return
            }
            self.commandCandidateTask = nil
            self.pendingCommandTranscript = nil
            self.finishCommand(transcript)
        }
    }

    private func finishCommand(_ transcript: String) {
        stopCapture()
        processCommand(transcript)
    }

    private func processCommand(_ transcript: String) {
        if Self.isShowAllCommand(transcript) {
            targetClass = nil
            targetFrames = 0
            announcedTarget = nil
            status = "Okay, showing everything."
            speakAndResumeWakeWord(status)
            return
        }

        guard let match = Self.targetClass(in: transcript) else {
            status = "I can't find “\(transcript)”. Try a COCO object such as bottle, chair, or phone."
            speakAndResumeWakeWord(status)
            return
        }

        targetClass = match
        targetFrames = 0
        announcedTarget = nil
        status = "Looking for \(match)."
        speakAndResumeWakeWord(status)
    }

    private func stopCapture() {
        isListening = false
        isListeningForWakeWord = false
        listeningMode = nil
        timeoutTask?.cancel()
        timeoutTask = nil
        wakeCandidateTask?.cancel()
        wakeCandidateTask = nil
        pendingWakeTranscript = nil
        commandCandidateTask?.cancel()
        commandCandidateTask = nil
        pendingCommandTranscript = nil
        if audioEngine.isRunning {
            audioEngine.stop()
        }
        if hasInputTap {
            audioEngine.inputNode.removeTap(onBus: 0)
            hasInputTap = false
        }
        recognitionRequest?.endAudio()
        recognitionTask?.cancel()
        recognitionRequest = nil
        recognitionTask = nil
        do {
            try AVAudioSession.sharedInstance().setActive(
                false,
                options: .notifyOthersOnDeactivation
            )
        } catch {
            status = "Voice input stopped, but audio could not be restored: \(error.localizedDescription)"
        }
    }

    private func beginCommandListening() {
        guard wakeWordEnabled, let recognizer, recognizer.isAvailable else { return }
        do {
            try beginRecognition(using: recognizer, mode: .command)
        } catch {
            status = "Could not listen for an object: \(error.localizedDescription)"
            speakAndResumeWakeWord(status)
        }
    }

    private func scheduleWakeWordRestart(after seconds: UInt64 = 1) {
        guard wakeWordEnabled else { return }
        restartTask?.cancel()
        restartTask = Task { [weak self] in
            do {
                try await Task.sleep(nanoseconds: seconds * 1_000_000_000)
            } catch {
                return
            }
            guard
                let self,
                self.wakeWordEnabled,
                !self.isListening,
                let recognizer = self.recognizer,
                recognizer.isAvailable
            else {
                return
            }
            do {
                try self.beginRecognition(using: recognizer, mode: .wakeWord)
            } catch {
                self.status = "Could not restart wake phrase listening: \(error.localizedDescription)"
                self.scheduleWakeWordRestart(after: 3)
            }
        }
    }

    private func speakAndResumeWakeWord(_ text: String) {
        if isListening {
            stopCapture()
        }
        speak(text) { [weak self] in
            self?.scheduleWakeWordRestart()
        }
    }

    private func speak(_ text: String, onFinish: (() -> Void)?) {
        synthesizer.stopSpeaking(at: .immediate)
        speechCompletion = onFinish
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = AVSpeechSynthesisVoice(language: "en-US")
        synthesizer.speak(utterance)
    }

    nonisolated func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer,
        didFinish utterance: AVSpeechUtterance
    ) {
        Task { @MainActor [weak self] in
            guard let self else { return }
            let completion = self.speechCompletion
            self.speechCompletion = nil
            completion?()
        }
    }

    private static func commandAfterWakeWord(in transcript: String) -> String? {
        let words = transcript.lowercased()
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
        let wakePhrases = [
            ["hey", "elvis"],
            ["hey", "elves"],
            ["hey", "elvish"],
            ["hey", "ellis"],
            ["hay", "elvis"],
            ["hey", "pelvis"],
            ["hey", "tell", "us"],
            ["hey", "tell", "this"],
            ["hey", "sell", "this"],
            ["hey", "help", "us"]
        ]

        for start in words.indices {
            for phrase in wakePhrases where Array(words[start...].prefix(phrase.count)) == phrase {
                return words.dropFirst(start + phrase.count).joined(separator: " ")
            }
        }
        return nil
    }

    private static func targetClass(in transcript: String) -> String? {
        let phrase = normalized(transcript)
        let candidates = [
            phrase,
            phrase.replacingOccurrences(of: "s$", with: "", options: .regularExpression),
            phrase.replacingOccurrences(
                of: "(s|x|z|ch|sh)es$",
                with: "$1",
                options: .regularExpression
            )
        ]

        for candidate in candidates {
            let target = aliases[candidate] ?? candidate
            if let supported = supportedClasses.first(where: { normalized($0) == target }) {
                return supported
            }
        }
        return nil
    }

    private static func isShowAllCommand(_ transcript: String) -> Bool {
        ["all", "all objects", "everything", "anything", "stop", "cancel", "clear", "reset"]
            .contains(normalized(transcript))
    }

    private static func normalized(_ text: String) -> String {
        text.lowercased()
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
            .filter { !fillerWords.contains($0) }
            .joined(separator: " ")
    }
}
