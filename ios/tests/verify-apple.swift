import Foundation

@main struct VerifyApple {
    @MainActor static func main() async throws {
        let engine = AppleSpeech()
        try await engine.prepare()
        for path in CommandLine.arguments.dropFirst() {
            let started = Date()
            let text = try await engine.transcribe(URL(fileURLWithPath: path))
            print(URL(fileURLWithPath: path).lastPathComponent, String(format: "%.2fs", Date().timeIntervalSince(started)), text)
        }
    }
}
