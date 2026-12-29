import Foundation
import AVFoundation

struct VoiceDraft: Codable {
    let id: String
    let date: String
    let today: String
    var text: String?
    var error: String?
    var partial: Bool? = nil
    var payload: [String: Any] {
        var result: [String: Any] = ["recordingId": id, "date": date, "today": today]
        if let text { result["text"] = text }
        if let error { result["error"] = error }
        if partial == true { result["partial"] = true }
        return result
    }
}

/// Original PCM stays on-device until JS confirms the calendar transaction.
@MainActor final class VoiceInbox {
    let engine = AppleSpeech()
    private let folder: URL
    private var recorder: AVAudioRecorder?
    private var active: VoiceDraft?
    private var analyzing = false
    private var opening = false
    init(folder: URL? = nil) {
        self.folder = folder ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("ODISVoicePending", isDirectory: true)
    }
    private func audio(_ id: String) -> URL { folder.appendingPathComponent(id + ".caf") }
    private func meta(_ id: String) -> URL { folder.appendingPathComponent(id + ".json") }
    private func valid(_ id: String) -> Bool { UUID(uuidString: id) != nil }
    private func ensureFolder() throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        #if os(iOS)
        var url = folder
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        #endif
    }
    private func save(_ draft: VoiceDraft) throws {
        try JSONEncoder().encode(draft).write(to: meta(draft.id), options: [.atomic])
    }
    private func load(_ id: String) throws -> VoiceDraft {
        guard valid(id), let draft = try? JSONDecoder().decode(VoiceDraft.self, from: Data(contentsOf: meta(id))) else { throw ODISVoiceError.invalid }
        return draft
    }
    func pending() -> [[String: Any]] {
        guard let entries = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return [] }
        return entries.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { url in
            guard let draft = try? load(url.deletingPathExtension().lastPathComponent),
                  draft.id != active?.id,
                  FileManager.default.fileExists(atPath: audio(draft.id).path) else { return nil }
            return draft.payload
        }
    }
    func start(date: String, today: String) async throws {
        guard !opening, !analyzing, active == nil else { throw ODISVoiceError.busy }
        opening = true
        defer { opening = false }
        if #unavailable(iOS 26.0, macOS 26.0) { try await engine.prepare() }
        #if os(iOS)
        let allowed = await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
            AVAudioSession.sharedInstance().requestRecordPermission { continuation.resume(returning: $0) }
        }
        guard allowed else { throw ODISVoiceError.permission }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement, options: [])
        try session.setActive(true)
        #endif
        let draft = VoiceDraft(id: UUID().uuidString, date: date, today: today, text: nil, error: nil)
        do {
            try ensureFolder()
            let recording = try AVAudioRecorder(url: audio(draft.id), settings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000,
                AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false
            ])
            guard recording.prepareToRecord(), recording.record() else { throw ODISVoiceError.empty }
            try save(draft)
            recorder = recording; active = draft
            // Download necessary Apple language assets in parallel; not a speech upload.
            Task { try? await engine.prepare() }
        } catch {
            try? FileManager.default.removeItem(at: audio(draft.id))
            try? FileManager.default.removeItem(at: meta(draft.id))
            deactivate(); throw error
        }
    }
    private func deactivate() {
        #if os(iOS)
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        #endif
    }
    func stop() async throws -> [String: Any] {
        guard var draft = active else { throw ODISVoiceError.invalid }
        if recorder?.isRecording != true { draft.partial = true; try save(draft) }
        recorder?.stop(); recorder = nil; active = nil; deactivate()
        return try await retry(draft.id)
    }
    func cancel() {
        // Preserve any audio already captured; never silently delete a user's speech.
        if var draft = active { draft.partial = true; try? save(draft) }
        recorder?.stop(); recorder = nil; active = nil; deactivate()
    }
    func retry(_ id: String) async throws -> [String: Any] {
        guard !opening, !analyzing, active == nil else { throw ODISVoiceError.busy }
        var draft = try load(id)
        if draft.text != nil { return draft.payload }
        analyzing = true
        defer { analyzing = false }
        do { draft.text = try await engine.transcribe(audio(id)); draft.error = nil }
        catch { draft.error = error.localizedDescription }
        try save(draft)
        return draft.payload
    }
    func acknowledge(_ id: String) throws {
        guard valid(id), id != active?.id else { throw ODISVoiceError.invalid }
        if FileManager.default.fileExists(atPath: audio(id).path) { try FileManager.default.removeItem(at: audio(id)) }
        if FileManager.default.fileExists(atPath: meta(id).path) { try FileManager.default.removeItem(at: meta(id)) }
    }
}
