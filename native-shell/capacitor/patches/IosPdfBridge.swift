import Foundation
import UIKit
import WebKit

/**
 * iOS Capacitor WKWebView 原生 PDF 下载与分享桥接示例（可选增强）。
 * 用法：在 ios/App/App/AppDelegate.swift 或自定义 CAPBridgeViewController 中：
 *   1. webView.configuration.userContentController.add(IosPdfBridge(viewController: self), name: "nativePdfBridge")
 *   2. 注入 blobHookScript，将 <a download href="blob:..."> 转为 Base64 发给 nativePdfBridge
 *   3. 写入应用 Documents/ 目录（因 Info.plist 开启了 UIFileSharingEnabled，iOS「文件」App 可直接查看），
 *      并自动弹出 UIActivityViewController 供保存/微信发送/打印。
 */
final class IosPdfBridge: NSObject, WKScriptMessageHandler {
    private weak var presenter: UIViewController?

    init(viewController: UIViewController) {
        self.presenter = viewController
    }

    static let blobHookScript = """
    (function() {
      if (window.__iosBlobDownloadHooked) return;
      window.__iosBlobDownloadHooked = true;
      const origClick = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function() {
        try {
          const href = this.getAttribute('href') || this.href || '';
          if (href.startsWith('blob:') && window.webkit?.messageHandlers?.nativePdfBridge) {
            const fileName = this.getAttribute('download') || ('day-in-and-day-out-' + Date.now() + '.pdf');
            fetch(href)
              .then(r => r.blob())
              .then(blob => {
                const reader = new FileReader();
                reader.onloadend = function() {
                  const base64 = String(reader.result || '').split(',')[1] || '';
                  if (base64) {
                    window.webkit.messageHandlers.nativePdfBridge.postMessage({ fileName, base64 });
                  }
                };
                reader.readAsDataURL(blob);
              })
              .catch(() => origClick.apply(this, arguments));
            return;
          }
        } catch (e) {}
        return origClick.apply(this, arguments);
      };
    })();
    """

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard
            message.name == "nativePdfBridge",
            let body = message.body as? [String: Any],
            let rawName = body["fileName"] as? String,
            let base64 = body["base64"] as? String,
            let data = Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
        else { return }

        let safeName = rawName
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
        let finalName = safeName.lowercased().hasSuffix(".pdf") ? safeName : "\(safeName).pdf"

        guard let docsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let fileURL = docsDir.appendingPathComponent(finalName)

        do {
            try data.write(to: fileURL, options: .atomic)
            DispatchQueue.main.async { [weak self] in
                guard let presenter = self?.presenter else { return }
                let sheet = UIActivityViewController(activityItems: [fileURL], applicationActivities: nil)
                if let popover = sheet.popoverPresentationController {
                    popover.sourceView = presenter.view
                    popover.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 0, height: 0)
                }
                presenter.present(sheet, animated: true)
            }
        } catch {
            print("[IosPdfBridge] Failed to save PDF: \(error)")
        }
    }
}
