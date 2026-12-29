import Foundation
import AVFoundation
import Speech

enum ODISVoiceError: LocalizedError {
    case unsupported, permission, empty, busy, invalid, timeout
    var errorDescription: String? {
        switch self {
        case .unsupported: return "Русская локальная диктовка недоступна на этом устройстве. Аудио не отправляется в сеть."
        case .permission: return "Разрешите микрофон и распознавание речи в настройках iOS."
        case .empty: return "Речь не распознана. Исходная запись сохранена для повтора."
        case .busy: return "Дождитесь завершения текущей записи."
        case .invalid: return "Запись не найдена."
        case .timeout: return "Распознавание не завершилось. Исходная запись сохранена."
        }
    }
}

/// Apple Speech processes audio on this device. No network recognition fallback.
@MainActor final class AppleSpeech {
    static let locale = Locale(identifier: "ru_RU")
    private var preparation: Task<Void, Error>?

    func prepare() async throws {
        if let task = preparation { try await task.value; return }
        let task = Task { @MainActor in
            if #available(iOS 26.0, macOS 26.0, *) {
                if SpeechTranscriber.isAvailable,
                   let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Self.locale) {
                    try await Self.install([SpeechTranscriber(locale: locale, preset: .transcription)])
                    return
                }
                if let locale = await DictationTranscriber.supportedLocale(equivalentTo: Self.locale) {
                    try await Self.install([DictationTranscriber(locale: locale, preset: .longDictation)])
                    return
                }
            }
            guard let recognizer = SFSpeechRecognizer(locale: Self.locale), recognizer.supportsOnDeviceRecognition else {
                throw ODISVoiceError.unsupported
            }
            let authorization = await withCheckedContinuation { (continuation: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
                SFSpeechRecognizer.requestAuthorization { continuation.resume(returning: $0) }
            }
            guard authorization == .authorized else { throw ODISVoiceError.permission }
        }
        preparation = task
        do { try await task.value } catch { preparation = nil; throw error }
    }

    @available(iOS 26.0, macOS 26.0, *)
    private static func install(_ modules: [any SpeechModule]) async throws {
        let state = await AssetInventory.status(forModules: modules)
        if state == .unsupported { throw ODISVoiceError.unsupported }
        if state != .installed {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) {
                try await request.downloadAndInstall()
            }
        }
        guard await AssetInventory.status(forModules: modules) == .installed else { throw ODISVoiceError.unsupported }
    }

    func transcribe(_ url: URL) async throws -> String {
        try await prepare()
        let result: String
        if #available(iOS 26.0, macOS 26.0, *) {
            if SpeechTranscriber.isAvailable,
               let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Self.locale) {
                result = try await transcribeModern(url, locale: locale)
            } else if let locale = await DictationTranscriber.supportedLocale(equivalentTo: Self.locale) {
                result = try await transcribeDictation(url, locale: locale)
            } else { result = try await transcribeLegacy(url) }
        } else { result = try await transcribeLegacy(url) }
        let clean = result.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty else { throw ODISVoiceError.empty }
        return clean
    }

    @available(iOS 26.0, macOS 26.0, *)
    private func transcribeModern(_ url: URL, locale: Locale) async throws -> String {
        let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let file = try AVAudioFile(forReading: url)
        let watchdog = Task {
            do { try await Task.sleep(for: .seconds(90)) } catch { return }
            await analyzer.cancelAndFinishNow()
        }
        defer { watchdog.cancel() }
        try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
        var parts: [String] = []
        do {
            for try await result in transcriber.results where result.isFinal {
                parts.append(String(result.text.characters))
            }
            return parts.joined(separator: " ")
        } catch { await analyzer.cancelAndFinishNow(); throw error }
    }

    @available(iOS 26.0, macOS 26.0, *)
    private func transcribeDictation(_ url: URL, locale: Locale) async throws -> String {
        let transcriber = DictationTranscriber(locale: locale, preset: .longDictation)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let file = try AVAudioFile(forReading: url)
        let watchdog = Task {
            do { try await Task.sleep(for: .seconds(90)) } catch { return }
            await analyzer.cancelAndFinishNow()
        }
        defer { watchdog.cancel() }
        try await analyzer.start(inputAudioFile: file, finishAfterFile: true)
        var parts: [String] = []
        do {
            for try await result in transcriber.results where result.isFinal {
                parts.append(String(result.text.characters))
            }
            return parts.joined(separator: " ")
        } catch { await analyzer.cancelAndFinishNow(); throw error }
    }

    private func transcribeLegacy(_ url: URL) async throws -> String {
        guard let recognizer = SFSpeechRecognizer(locale: Self.locale), recognizer.supportsOnDeviceRecognition,
              SFSpeechRecognizer.authorizationStatus() == .authorized else { throw ODISVoiceError.unsupported }
        let request = SFSpeechURLRecognitionRequest(url: url)
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.taskHint = .dictation
        request.contextualStrings = ["сегодня", "завтра", "послезавтра", "посмотреть фильм", "запиши", "на работу"]
        let waiter = LegacyWaiter()
        return try await withCheckedThrowingContinuation { continuation in
            waiter.continuation = continuation
            waiter.task = recognizer.recognitionTask(with: request) { result, error in
                Task { @MainActor in
                    if let result, result.isFinal { waiter.finish(.success(result.bestTranscription.formattedString)) }
                    else if let error { waiter.finish(.failure(error)) }
                }
            }
            waiter.timer = Task { @MainActor in
                do { try await Task.sleep(for: .seconds(90)) } catch { return }
                waiter.finish(.failure(ODISVoiceError.timeout))
            }
        }
    }
}

@MainActor private final class LegacyWaiter {
    var continuation: CheckedContinuation<String, Error>?
    var task: SFSpeechRecognitionTask?
    var timer: Task<Void, Never>?
    func finish(_ value: Result<String, Error>) {
        guard let continuation else { return }
        self.continuation = nil
        timer?.cancel(); timer = nil
        task?.cancel(); task = nil
        continuation.resume(with: value)
    }
}
