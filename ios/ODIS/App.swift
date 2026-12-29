import UIKit
import WebKit

@main final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool { true }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = ODISController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

@MainActor final class ODISController: UIViewController, WKNavigationDelegate, WKScriptMessageHandlerWithReply {
    private let voice = VoiceInbox()
    private var webView: WKWebView!
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 7/255, green: 19/255, blue: 45/255, alpha: 1)
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.defaultWebpagePreferences.preferredContentMode = .mobile
        let root = Bundle.main.bundleURL.appendingPathComponent("Web", isDirectory: true)
        config.setURLSchemeHandler(WebAssets(root: root), forURLScheme: WebAssets.scheme)
        config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "odisSpeech")
        webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        webView.load(URLRequest(url: URL(string: "odis://localhost/index.html")!))
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        // The privileged bridge is accessible only from the bundled ODIS page.
        decisionHandler(WebAssets.trusted(navigationAction.request.url) ? .allow : .cancel)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, WebAssets.trusted(message.frameInfo.request.url),
              let body = message.body as? [String: Any], let action = body["action"] as? String else {
            replyHandler(nil, "Недопустимый вызов."); return
        }
        Task { @MainActor in
            do {
                switch action {
                case "prepare":
                    try await voice.engine.prepare()
                    replyHandler(["ready": true], nil)
                case "start":
                    guard let date = body["date"] as? String, let today = body["today"] as? String,
                          date.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil,
                          today.range(of: #"^\d{4}-\d{2}-\d{2}$"#, options: .regularExpression) != nil else {
                        throw ODISVoiceError.invalid
                    }
                    try await voice.start(date: date, today: today)
                    replyHandler(["started": true], nil)
                case "stop": replyHandler(try await voice.stop(), nil)
                case "cancel": voice.cancel(); replyHandler(["ok": true], nil)
                case "pending": replyHandler(voice.pending(), nil)
                case "retry":
                    guard let id = body["recordingId"] as? String else { throw ODISVoiceError.invalid }
                    replyHandler(try await voice.retry(id), nil)
                case "ack":
                    guard let id = body["recordingId"] as? String else { throw ODISVoiceError.invalid }
                    try voice.acknowledge(id); replyHandler(["ok": true], nil)
                case "exportBackup":
                    guard let text = body["text"] as? String, text.utf8.count < 20_000_000,
                          let name = body["name"] as? String,
                          name.range(of: #"^odis-\d{4}-\d{2}-\d{2}\.json$"#, options: .regularExpression) != nil else { throw ODISVoiceError.invalid }
                    try shareBackup(text, name: name); replyHandler(["ok": true], nil)
                default: throw ODISVoiceError.invalid
                }
            } catch { replyHandler(nil, error.localizedDescription) }
        }
    }

    private func shareBackup(_ text: String, name: String) throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let file = directory.appendingPathComponent(name)
        try text.write(to: file, atomically: true, encoding: .utf8)
        let activity = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        activity.popoverPresentationController?.sourceView = view
        activity.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
        activity.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: directory) }
        present(activity, animated: true)
    }
}
