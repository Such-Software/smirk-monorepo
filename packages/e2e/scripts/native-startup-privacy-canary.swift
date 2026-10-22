import Foundation
import Darwin
import AppKit
import WebKit

// Synthetic traffic only. Destinations are loopback or a fresh reserved-domain query.
func finish(_ ok: Bool, _ kind: String) -> Never {
    let result: [String: Any] = ["completed": ok, "kind": kind]
    print(String(data: try! JSONSerialization.data(withJSONObject: result), encoding: .utf8)!)
    exit(ok ? 0 : 1)
}
let args = Array(CommandLine.arguments.dropFirst())
guard args.count == 2 else { finish(false, "arguments") }
let kind = args[0]
final class DNSWitness: NSObject, WKScriptMessageHandler {
    var started = false
    var completed = false
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.body as? String == "started" { started = true }
        if message.body as? String == "complete" { completed = true }
    }
}
if kind == "dns" || kind == "webkit-dns" {
    guard args[1].range(of: "^[a-f0-9]{24}\\.example\\.com$", options: .regularExpression) != nil else { finish(false, kind) }
    if kind == "webkit-dns" {
        let application = NSApplication.shared
        application.setActivationPolicy(.prohibited)
        let witness = DNSWitness()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(witness, name: "witness")
        let view = WKWebView(frame: .zero, configuration: config)
        let script = "<script>(async()=>{const p=fetch('https://\(args[1])/smirk-public-canary',{credentials:'omit'});window.webkit.messageHandlers.witness.postMessage('started');try{await p}catch{}window.webkit.messageHandlers.witness.postMessage('complete')})()</script>"
        view.loadHTMLString(script, baseURL: nil)
        let deadline = Date().addingTimeInterval(8)
        while !witness.completed && Date() < deadline {
            _ = RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }
        view.stopLoading()
        finish(witness.started && witness.completed, kind)
    }
    var hint = addrinfo(), result: UnsafeMutablePointer<addrinfo>?
    hint.ai_family = AF_UNSPEC
    hint.ai_socktype = SOCK_STREAM
    _ = getaddrinfo(args[1], nil, &hint, &result)
    if let result { freeaddrinfo(result) }
    // NXDOMAIN is expected. Only captured DNS packets establish the witness.
    finish(true, kind)
}
guard let port = UInt16(args[1]), port > 1024 else { finish(false, kind) }
if kind == "http" {
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.urlCache = nil
    config.timeoutIntervalForRequest = 5
    let session = URLSession(configuration: config)
    let semaphore = DispatchSemaphore(value: 0)
    var valid = false
    let task = session.dataTask(with: URL(string: "http://127.0.0.1:\(port)/native-canary")!) { _, response, error in
        valid = error == nil && (response as? HTTPURLResponse)?.statusCode == 204
        semaphore.signal()
    }
    task.resume()
    let completed = semaphore.wait(timeout: .now() + 7) == .success
    session.invalidateAndCancel()
    finish(completed && valid, kind)
}
let ipv6 = kind.hasSuffix("6")
let udp = kind.hasPrefix("udp")
guard ["tcp6", "udp4", "udp6"].contains(kind) else { finish(false, kind) }
let descriptor = socket(ipv6 ? AF_INET6 : AF_INET, udp ? SOCK_DGRAM : SOCK_STREAM, 0)
guard descriptor >= 0 else { finish(false, kind) }
var status: Int32 = -1
if ipv6 {
    var address = sockaddr_in6()
    address.sin6_len = UInt8(MemoryLayout<sockaddr_in6>.size)
    address.sin6_family = sa_family_t(AF_INET6)
    address.sin6_port = port.bigEndian
    address.sin6_addr = in6addr_loopback
    status = withUnsafePointer(to: &address) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in6>.size)) }
    }
} else {
    var address = sockaddr_in()
    address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
    address.sin_family = sa_family_t(AF_INET)
    address.sin_port = port.bigEndian
    address.sin_addr.s_addr = inet_addr("127.0.0.1")
    status = withUnsafePointer(to: &address) { pointer in
        pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(descriptor, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) }
    }
}
guard status == 0 else { close(descriptor); finish(false, kind) }
let message = udp ? "smirk-public-packet-canary" : "GET /native-canary HTTP/1.0\r\nHost: localhost\r\nConnection: close\r\n\r\n"
let count = message.withCString { send(descriptor, $0, strlen($0), 0) }
shutdown(descriptor, SHUT_RDWR)
close(descriptor)
finish(count > 0, kind)
