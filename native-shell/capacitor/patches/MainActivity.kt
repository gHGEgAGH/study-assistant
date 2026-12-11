package com.dayinanddayout.study

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.getcapacitor.BridgeActivity
import com.getcapacitor.BridgeWebChromeClient
import java.io.File
import java.io.FileOutputStream

/**
 * Capacitor Android 原生桥接增强版 MainActivity（放入 android/app/src/main/java/.../MainActivity.kt）。
 *
 * 解决原生 WebView 4 大痛点：
 * 1. 大 PDF（<= 500MB）零拷贝选择：通过 SAF (ACTION_OPEN_DOCUMENT) 直接把 content:// Uri 流式交给 WebView，不进内存。
 * 2. 后置相机拍照：拦截 <input capture="environment">，通过 FileProvider 调起系统相机拍照并回传高清原图 Uri。
 * 3. 客户端 blob: PDF 下载落盘：注入 window.NativePdfBridge，拦截 pdfExport.ts 生成的 blob: 链接，写入系统 Downloads 并调起分享/打开。
 * 4. 麦克风/语音权限申请与降级：处理 WebView PermissionRequest，并向前端暴露原生权限状态检测。
 */
class MainActivity : BridgeActivity() {

    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraUri: Uri? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingCameraActionAfterPermission: (() -> Unit)? = null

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
                request.grant(request.resources)
            } else {
                request.deny()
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
        configureWebViewBridge()
    }

    private fun configureWebViewBridge() {
        val webView: WebView = bridge?.webView ?: return

        // 1. 注入客户端 PDF blob 落盘桥接对象
        webView.addJavascriptInterface(NativePdfJsBridge(), "NativePdfBridge")

        // 2. 注入 blob: 下载拦截脚本（不修改线上 frontend 代码即可兼容 pdfExport.ts 的 <a download>）
        val blobHookScript = """
            (function() {
              if (window.__nativeBlobDownloadHooked) return;
              window.__nativeBlobDownloadHooked = true;
              const origClick = HTMLAnchorElement.prototype.click;
              HTMLAnchorElement.prototype.click = function() {
                try {
                  const href = this.getAttribute('href') || this.href || '';
                  if (href.startsWith('blob:') && window.NativePdfBridge) {
                    const fileName = this.getAttribute('download') || ('day-in-and-day-out-' + Date.now() + '.pdf');
                    fetch(href)
                      .then(r => r.blob())
                      .then(blob => {
                        const reader = new FileReader();
                        reader.onloadend = function() {
                          const base64 = String(reader.result || '').split(',')[1] || '';
                          if (base64) {
                            window.NativePdfBridge.savePdfBase64(fileName, base64);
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
                    runOnUiThread { request.grant(request.resources) }
                } else {
                    pendingWebPermissionRequest = request
                    permissionLauncher.launch(needed.toTypedArray())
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
                val acceptTypes = fileChooserParams?.acceptTypes
                    ?.filter { it.isNotBlank() }
                    ?.ifEmpty { listOf("*/*") }
                    ?: listOf("*/*")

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

    inner class NativePdfJsBridge {
        @JavascriptInterface
        fun savePdfBase64(rawFileName: String, base64Data: String) {
            val safeName = rawFileName.replace(Regex("[^a-zA-Z0-9._\\-\\u4e00-\\u9fa5]"), "_")
                .let { if (it.endsWith(".pdf", ignoreCase = true)) it else "$it.pdf" }

            try {
                val bytes = Base64.decode(base64Data, Base64.DEFAULT)
                val savedUri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    val values = ContentValues().apply {
                        put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                        put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
                        put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/dayinanddayout")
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
                        "dayinanddayout"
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
                    Toast.makeText(
                        this@MainActivity,
                        "PDF 已保存至系统下载目录：$safeName",
                        Toast.LENGTH_LONG
                    ).show()

                    // 自动唤起系统打开/分享面板，方便直接用 WPS/微信/系统预览打开
                    if (savedUri != null) {
                        val openIntent = Intent(Intent.ACTION_VIEW).apply {
                            setDataAndType(savedUri, "application/pdf")
                            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        }
                        runCatching {
                            startActivity(Intent.createChooser(openIntent, "打开或分享试卷 PDF"))
                        }
                    }
                }
            } catch (e: Exception) {
                runOnUiThread {
                    Toast.makeText(
                        this@MainActivity,
                        "PDF 保存失败：${e.localizedMessage ?: "未知错误"}",
                        Toast.LENGTH_LONG
                    ).show()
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
