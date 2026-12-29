import Foundation
import WebKit

/// Serve only bundled, immutable app files to WebKit. No HTTP server or network dependency.
final class WebAssets: NSObject, WKURLSchemeHandler {
    static let scheme = "odis"
    static let host = "localhost"
    let root: URL
    init(root: URL) { self.root = root.resolvingSymlinksInPath().standardizedFileURL }
    static func trusted(_ url: URL?) -> Bool {
        url?.scheme == scheme && url?.host == host && url?.user == nil && url?.password == nil && url?.port == nil
    }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard Self.trusted(task.request.url), let url = task.request.url,
              task.request.httpMethod == "GET" || task.request.httpMethod == "HEAD" else {
            task.didFailWithError(URLError(.unsupportedURL)); return
        }
        let path = url.path.isEmpty || url.path == "/" ? "index.html" : String(url.path.dropFirst())
        let file = root.appendingPathComponent(path).resolvingSymlinksInPath().standardizedFileURL
        let mime: [String: String] = ["html":"text/html; charset=utf-8", "js":"application/javascript; charset=utf-8",
                                     "css":"text/css; charset=utf-8", "png":"image/png", "json":"application/json",
                                     "webmanifest":"application/manifest+json", "svg":"image/svg+xml"]
        guard file.path.hasPrefix(root.path + "/"), let type = mime[file.pathExtension.lowercased()],
              let data = try? Data(contentsOf: file) else {
            task.didFailWithError(URLError(.fileDoesNotExist)); return
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": type, "Content-Length": String(data.count), "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"
        ])!
        task.didReceive(response)
        if task.request.httpMethod != "HEAD" { task.didReceive(data) }
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
