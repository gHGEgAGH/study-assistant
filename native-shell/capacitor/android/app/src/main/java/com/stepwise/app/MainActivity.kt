package com.stepwise.app

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebChromeClient
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Capacitor Android 原生桥接增强版 MainActivity（放入 android/app/src/main/java/.../MainActivity.kt）。
 *
 * 解决原生 WebView 痛点：
 * 1. Android 15 (targetSdk 35) 强制 edge-to-edge 安全区避让：通过 WindowInsetsCompat 为系统栏与刘海屏预留原生 padding。
 * 2. 返回键/手势分级处理：先交由前端 window.__stepwiseOnBack 关闭抽屉/浮层，再走 WebView 历史回退，最后「再按一次退出」。
 * 3. 大 PDF（<= 500MB）零拷贝选择与 MIME 标准化：通过 SAF (ACTION_OPEN_DOCUMENT) 映射 .docx/.md/.pdf 等标准 MIME，避免部分 ROM 灰选。
 * 4. 后置相机拍照与缓存清理：拦截 <input capture="environment">，启动时自动清理超过 24 小时的临时拍照文件。
 * 5. 客户端 blob:/data:image/ 下载落盘：在 document 捕获阶段拦截 <a download> 及 blob:/data:image/ 点击，后台线程解码写入 Downloads。
 * 6. 麦克风/语音权限申请与取消清理：处理 WebView PermissionRequest 及 onPermissionRequestCanceled。
 */
class MainActivity : BridgeActivity() {

    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingCameraActionAfterPermission: (() -> Unit)? = null
    private var lastBackPressedAt: Long = 0L

    private val ioExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { results ->
        // 1) 若正在等待相机拍照权限
        pendingCameraActionAfterPermission?.let { action ->
            pendingCameraActionAfterPermission = null
            if (results[Manifest.permission.CAMERA] == true) {
                action()
            } else {
                Toast.makeText(this, "未授予相机权限，请从相册或文件选择图片", Toast.LENGTH_SHORT).show()
                clearPendingFileCallback()
            }
            return@registerForActivityResult
        }

        // 2) 若正在等待 WebRTC/语音权限
        pendingWebPermissionRequest?.let { request ->
            val audioGranted = ContextCompat.checkSelfPermission(
                this, Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            val cameraGranted = ContextCompat.checkSelfPermission(
                this, Manifest.permission.CAMERA
            ) == PackageManager.PERMISSION_GRANTED

            val wantsAudio = request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
            val wantsVideo = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)

            if ((!wantsAudio || audioGranted) && (!wantsVideo || cameraGranted)) {
                runCatching { request.grant(request.resources) }
            } else {
                runCatching { request.deny() }
                Toast.makeText(this, "麦克风或相机权限被拒绝，可在系统设置中开启或改用输入法语音", Toast.LENGTH_LONG).show()
            }
            pendingWebPermissionRequest = null
        }
    }

    private val cameraLauncher = registerForActivityResult(
        ActivityResultContracts.TakePicture()
    ) { success ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        val uri = pendingCameraUri
        pendingCameraUri = null
        if (callback != null) {
            if (success && uri != null) {
                callback.onReceiveValue(arrayOf(uri))
            } else {
                callback.onReceiveValue(null)
            }
        }
    }

    private val documentPickerLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = pendingFileCallback
        pendingFileCallback = null
        if (callback == null) return@registerForActivityResult

        if (result.resultCode != Activity.RESULT_OK || result.data == null) {
            callback.onReceiveValue(null)
            return@registerForActivityResult
        }

        val data = result.data!!
        val uris = mutableListOf<Uri>()
        val clipData = data.clipData
        if (clipData != null && clipData.itemCount > 0) {
            for (i in 0 until clipData.itemCount) {
                clipData.getItemAt(i).uri?.let { uris.add(it) }
            }
        } else {
            data.data?.let { uris.add(it) }
        }

        // 授予持久只读 URI 权限，便于大文件（最高 500MB）分片上传期间持续流式读取
        for (uri in uris) {
            try {
                contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION
                )
            } catch (_: SecurityException) {
                // 部分来源不支持 persistable 权限，单次会话仍可通过 ContentResolver 读取
            }
        }

        callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        applyEdgeToEdgeInsets()
        cleanupOldCameraCaptures()
        configureWebViewBridge()
        registerBackPressHandler()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        findViewById<View>(android.R.id.content)?.let { contentView ->
            updateSystemBarAppearance(contentView, newConfig)
        }
    }

    override fun onDestroy() {
        ioExecutor.shutdown()
        super.onDestroy()
    }

    /**
     * Android 15 (targetSdk 35) 强制 edge-to-edge 兜底：
     * - 仅消费 systemBars + displayCutout inset 并应用为根容器 padding，返回 CONSUMED 避免与 Web 侧 env(safe-area-inset-*) 叠加双倍留白；
     * - 软键盘避让交由 Manifest 中的 windowSoftInputMode="adjustResize" 负责，不叠加 ime() inset。
     */
    private fun applyEdgeToEdgeInsets() {
        val contentView = findViewById<View>(android.R.id.content) ?: return
        updateSystemBarAppearance(contentView, resources.configuration)

        ViewCompat.setOnApplyWindowInsetsListener(contentView) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            )
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom)
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.requestApplyInsets(contentView)
    }

    private fun updateSystemBarAppearance(contentView: View, configuration: Configuration) {
        val isNightMode =
            (configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        contentView.setBackgroundColor(
            Color.parseColor(if (isNightMode) "#0F141E" else "#FAF9F6")
        )
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !isNightMode
            isAppearanceLightNavigationBars = !isNightMode
        }
    }

    private fun registerBackPressHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView == null) {
                    handleDoubleBackToExit()
                    return
                }
                webView.evaluateJavascript(
                    "(function(){ try { return (typeof window.__stepwiseOnBack === 'function' && window.__stepwiseOnBack()) ? '1' : '0'; } catch (e) { return '0'; } })()"
                ) { rawResult ->
                    val normalized = rawResult?.trim()?.trim('"')
                    if (normalized == "1" || normalized == "true") {
                        return@evaluateJavascript
                    }
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        handleDoubleBackToExit()
                    }
                }
            }
        })
    }

    private fun handleDoubleBackToExit() {
        val now = System.currentTimeMillis()
        if (now - lastBackPressedAt <= 2000L) {
            finish()
        } else {
            lastBackPressedAt = now
            Toast.makeText(this, "再按一次退出应用", Toast.LENGTH_SHORT).show()
        }
    }

    private fun cleanupOldCameraCaptures() {
        ioExecutor.execute {
            val photoDir = File(cacheDir, "camera_captures")
            if (!photoDir.exists() || !photoDir.isDirectory) return@execute
            val cutoffMs = System.currentTimeMillis() - 24L * 60L * 60L * 1000L
            photoDir.listFiles()?.forEach { file ->
                if (file.isFile && file.lastModified() < cutoffMs) {
                    runCatching { file.delete() }
                }
            }
        }
    }

    private fun configureWebViewBridge() {
        val webView: WebView = bridge?.webView ?: return

        // 1. 注入客户端文件/PDF blob 落盘桥接对象
        webView.addJavascriptInterface(NativePdfJsBridge(), "NativePdfBridge")

        // 2. 注入下载拦截脚本：在 document 捕获阶段拦截带 download 属性或 blob:/data:image/ 的 <a> 点击（兼容手动「重新下载」与 PNG/PDF 导出）
        val blobHookScript = """
            (function() {
              if (window.__nativeBlobDownloadHooked) return;
              window.__nativeBlobDownloadHooked = true;

              function inferExtFromMime(mime) {
                if (!mime) return '.pdf';
                var m = mime.toLowerCase();
                if (m.indexOf('image/png') === 0) return '.png';
                if (m.indexOf('image/jpeg') === 0 || m.indexOf('image/jpg') === 0) return '.jpg';
                if (m.indexOf('image/webp') === 0) return '.webp';
                if (m.indexOf('image/svg') === 0) return '.svg';
                if (m.indexOf('application/json') === 0) return '.json';
                if (m.indexOf('text/markdown') === 0) return '.md';
                if (m.indexOf('text/plain') === 0) return '.txt';
                if (m.indexOf('text/csv') === 0) return '.csv';
                return '.pdf';
              }

              function defaultFileName(mime) {
                return 'stepwise-' + Date.now() + inferExtFromMime(mime);
              }

              function saveAnchorViaBridge(anchor) {
                try {
                  if (!anchor || !window.NativePdfBridge) return false;
                  var href = anchor.getAttribute('href') || anchor.href || '';
                  if (!href) return false;

                  var hasDownload = anchor.hasAttribute('download');
                  var isBlob = href.indexOf('blob:') === 0;
                  var isDataImage = href.indexOf('data:image/') === 0;
                  var isData = href.indexOf('data:') === 0;

                  if (!isBlob && !isDataImage && !(hasDownload && (isData || href.indexOf('http://') === 0 || href.indexOf('https://') === 0 || href.indexOf('/') === 0))) {
                    return false;
                  }

                  var downloadAttr = (anchor.getAttribute('download') || '').trim();

                  if (isData) {
                    var commaIdx = href.indexOf(',');
                    if (commaIdx === -1) return false;
                    var meta = href.slice(5, commaIdx);
                    var mime = (meta.split(';')[0] || '').trim();
                    var isBase64 = meta.indexOf(';base64') !== -1;
                    var dataFileName = downloadAttr || defaultFileName(mime);
                    if (isBase64) {
                      var b64 = href.slice(commaIdx + 1);
                      if (b64) {
                        window.NativePdfBridge.savePdfBase64(dataFileName, b64);
                        return true;
                      }
                      return false;
                    }
                  }

                  fetch(href)
                    .then(function(r) { return r.blob(); })
                    .then(function(blob) {
                      var mime = blob && blob.type ? blob.type : '';
                      var fileName = downloadAttr || defaultFileName(mime);
                      var reader = new FileReader();
                      reader.onloadend = function() {
                        var res = String(reader.result || '');
                        var idx = res.indexOf(',');
                        var base64 = idx >= 0 ? res.slice(idx + 1) : '';
                        if (base64) {
                          window.NativePdfBridge.savePdfBase64(fileName, base64);
                        }
                      };
                      reader.readAsDataURL(blob);
                    })
                    .catch(function() {});
                  return true;
                } catch (e) {
                  return false;
                }
              }

              document.addEventListener('click', function(event) {
                try {
                  var target = event.target;
                  var el = target && target.nodeType === 1 ? target : (target && target.parentElement);
                  var anchor = el && typeof el.closest === 'function' ? el.closest('a') : null;
                  if (!anchor) return;
                  if (saveAnchorViaBridge(anchor)) {
                    event.preventDefault();
                    event.stopPropagation();
                  }
                } catch (e) {}
              }, true);

              var origClick = HTMLAnchorElement.prototype.click;
              HTMLAnchorElement.prototype.click = function() {
                try {
                  if (!this.isConnected && saveAnchorViaBridge(this)) {
                    return;
                  }
                } catch (e) {}
                return origClick.apply(this, arguments);
              };
            })();
        """.trimIndent()

        // 3. 覆盖 Capacitor WebChromeClient 以支持 SAF 大文件多选、后置相机与语音权限
        webView.webChromeClient = object : BridgeWebChromeClient(bridge) {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                if (newProgress == 100) {
                    view?.evaluateJavascript(blobHookScript, null)
                }
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                val needed = mutableListOf<String>()
                if (request.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                ) {
                    needed.add(Manifest.permission.RECORD_AUDIO)
                }
                if (request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE) &&
                    ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED
                ) {
                    needed.add(Manifest.permission.CAMERA)
                }

                if (needed.isEmpty()) {
                    runOnUiThread { runCatching { request.grant(request.resources) } }
                } else {
                    pendingWebPermissionRequest = request
                    permissionLauncher.launch(needed.toTypedArray())
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                super.onPermissionRequestCanceled(request)
                if (request == null || pendingWebPermissionRequest === request) {
                    pendingWebPermissionRequest = null
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                if (filePathCallback == null) return false
                clearPendingFileCallback()
                pendingFileCallback = filePathCallback

                val isCapture = fileChooserParams?.isCaptureEnabled == true
                val acceptTypes = normalizeAcceptMimeTypes(fileChooserParams?.acceptTypes)

                // 若网页明确触发了 capture="environment"（拍照搜题/批改）
                if (isCapture && acceptTypes.any { it.startsWith("image") || it == "*/*" }) {
                    launchRearCameraWithPermissionCheck()
                    return true
                }

                // 常规文件选择：走 SAF ACTION_OPEN_DOCUMENT，直接流式返回 content:// Uri，避免 500MB PDF 内存溢出
                val allowMultiple = fileChooserParams?.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = if (acceptTypes.size == 1) acceptTypes.first() else "*/*"
                    if (acceptTypes.size > 1) {
                        putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                    }
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, allowMultiple)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }

                try {
                    documentPickerLauncher.launch(intent)
                } catch (_: Exception) {
                    clearPendingFileCallback()
                    return super.onShowFileChooser(webView, filePathCallback, fileChooserParams)
                }
                return true
            }
        }
    }

    /**
     * 将 WebView <input accept="..."> 中的扩展名（如 .docx/.md/.pdf）规范化为标准 MIME 类型，
     * 修复部分国产 Android ROM 在 SAF 中无法勾选 DOCX/MD 文件的问题。
     */
    private fun normalizeAcceptMimeTypes(rawAcceptTypes: Array<String>?): List<String> {
        if (rawAcceptTypes == null || rawAcceptTypes.isEmpty()) return listOf("*/*")
        val normalized = LinkedHashSet<String>()
        for (raw in rawAcceptTypes) {
            for (part in raw.split(',')) {
                val token = part.trim().lowercase(Locale.ROOT)
                if (token.isEmpty()) continue
                if (token == "*/*" || token == "*") return listOf("*/*")

                val mapped = when (token) {
                    ".pdf" -> "application/pdf"
                    ".docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    ".doc" -> "application/msword"
                    ".pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                    ".ppt" -> "application/vnd.ms-powerpoint"
                    ".xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    ".xls" -> "application/vnd.ms-excel"
                    ".md", ".markdown", ".txt", ".csv", "text/markdown", "text/x-markdown" -> "text/*"
                    ".json" -> "application/json"
                    ".png" -> "image/png"
                    ".jpg", ".jpeg" -> "image/jpeg"
                    ".webp" -> "image/webp"
                    ".gif" -> "image/gif"
                    ".heic", ".heif" -> "image/*"
                    ".zip" -> "application/zip"
                    else -> {
                        if (token.contains('/')) {
                            token
                        } else {
                            val ext = token.removePrefix(".")
                            MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "*/*"
                        }
                    }
                }
                if (mapped == "*/*") return listOf("*/*")
                normalized.add(mapped)
            }
        }
        return if (normalized.isEmpty()) listOf("*/*") else normalized.toList()
    }

    private fun launchRearCameraWithPermissionCheck() {
        val launchCamera = {
            try {
                val photoDir = File(cacheDir, "camera_captures").apply { mkdirs() }
                val photoFile = File(photoDir, "capture_${System.currentTimeMillis()}.jpg")
                val photoUri = FileProvider.getUriForFile(
                    this,
                    "${applicationContext.packageName}.fileprovider",
                    photoFile
                )
                pendingCameraUri = photoUri
                cameraLauncher.launch(photoUri)
            } catch (_: Exception) {
                Toast.makeText(this, "无法启动相机，请改选本地照片", Toast.LENGTH_SHORT).show()
                clearPendingFileCallback()
            }
        }

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            launchCamera()
        } else {
            pendingCameraActionAfterPermission = launchCamera
            permissionLauncher.launch(arrayOf(Manifest.permission.CAMERA))
        }
    }

    private fun clearPendingFileCallback() {
        pendingFileCallback?.onReceiveValue(null)
        pendingFileCallback = null
        pendingCameraUri = null
    }

    private fun resolveDownloadFileMeta(rawFileName: String): Triple<String, String, String> {
        val cleaned = rawFileName.trim()
            .replace(Regex("[^a-zA-Z0-9._\\-\\u4e00-\\u9fa5]"), "_")
            .ifBlank { "stepwise-${System.currentTimeMillis()}.pdf" }
        val lower = cleaned.lowercase(Locale.ROOT)
        return when {
            lower.endsWith(".pdf") -> Triple(cleaned, "application/pdf", "PDF")
            lower.endsWith(".png") -> Triple(cleaned, "image/png", "图片")
            lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> Triple(cleaned, "image/jpeg", "图片")
            lower.endsWith(".webp") -> Triple(cleaned, "image/webp", "图片")
            lower.endsWith(".svg") -> Triple(cleaned, "image/svg+xml", "图片")
            lower.endsWith(".json") -> Triple(cleaned, "application/json", "文件")
            lower.endsWith(".md") -> Triple(cleaned, "text/markdown", "文件")
            lower.endsWith(".txt") -> Triple(cleaned, "text/plain", "文件")
            lower.endsWith(".csv") -> Triple(cleaned, "text/csv", "文件")
            else -> Triple("$cleaned.pdf", "application/pdf", "PDF")
        }
    }

    private fun notifyJsFileSaveResult(ok: Boolean, fileName: String, errorMessage: String?) {
        val webView = bridge?.webView ?: return
        val quotedName = JSONObject.quote(fileName)
        val quotedErr = if (errorMessage != null) JSONObject.quote(errorMessage) else "null"
        val script = """
            (function() {
              try {
                var detail = { ok: $ok, fileName: $quotedName, error: $quotedErr };
                if (typeof window.__onNativePdfSaved === 'function') {
                  window.__onNativePdfSaved(detail);
                }
                window.dispatchEvent(new CustomEvent('stepwise:native-file-saved', { detail: detail }));
              } catch (e) {}
            })();
        """.trimIndent()
        webView.evaluateJavascript(script, null)
    }

    inner class NativePdfJsBridge {
        @JavascriptInterface
        fun savePdfBase64(rawFileName: String, base64Data: String) {
            val (safeName, mimeType, fileLabel) = resolveDownloadFileMeta(rawFileName)

            ioExecutor.execute {
                try {
                    val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                    val savedUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        val values = ContentValues().apply {
                            put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                            put(MediaStore.Downloads.MIME_TYPE, mimeType)
                            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Stepwise")
                            put(MediaStore.Downloads.IS_PENDING, 1)
                        }
                        val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                        if (uri != null) {
                            contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                            values.clear()
                            values.put(MediaStore.Downloads.IS_PENDING, 0)
                            contentResolver.update(uri, values, null, null)
                        }
                        uri
                    } else {
                        @Suppress("DEPRECATION")
                        val dir = File(
                            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                            "Stepwise"
                        ).apply { mkdirs() }
                        val outFile = File(dir, safeName)
                        FileOutputStream(outFile).use { it.write(bytes) }
                        FileProvider.getUriForFile(
                            this@MainActivity,
                            "${applicationContext.packageName}.fileprovider",
                            outFile
                        )
                    }

                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        Toast.makeText(
                            this@MainActivity,
                            "${fileLabel}已保存至系统下载目录：$safeName",
                            Toast.LENGTH_LONG
                        ).show()
                        notifyJsFileSaveResult(true, safeName, null)

                        // 自动唤起系统打开/分享面板，方便直接用 WPS/微信/相册/系统预览打开
                        if (savedUri != null) {
                            val openIntent = Intent(Intent.ACTION_VIEW).apply {
                                setDataAndType(savedUri, mimeType)
                                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            }
                            runCatching {
                                startActivity(Intent.createChooser(openIntent, "打开或分享$fileLabel"))
                            }
                        }
                    }
                } catch (e: Exception) {
                    val errMsg = e.localizedMessage ?: "未知错误"
                    runOnUiThread {
                        if (isFinishing || isDestroyed) return@runOnUiThread
                        Toast.makeText(
                            this@MainActivity,
                            "${fileLabel}保存失败：$errMsg",
                            Toast.LENGTH_LONG
                        ).show()
                        notifyJsFileSaveResult(false, safeName, errMsg)
                    }
                }
            }
        }

        @JavascriptInterface
        fun hasSpeechRecognitionSupport(): Boolean {
            // 部分国产 Android ROM 精简了 Google 语音服务时，前端据此决定是否提示改用输入法语音按钮
            val pm = packageManager
            val intent = Intent("android.speech.action.RECOGNIZE_SPEECH")
            return intent.resolveActivity(pm) != null
        }
    }
}
