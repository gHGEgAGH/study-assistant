import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:share_plus/share_plus.dart';
import 'package:webview_flutter/webview_flutter.dart';
import 'package:webview_flutter_android/webview_flutter_android.dart';
import 'package:webview_flutter_wkwebview/webview_flutter_wkwebview.dart';

/// 将此处替换为你的线上 Render HTTPS 域名（必须为 https://）
const String kRemoteAppUrl = 'https://your-service-name.onrender.com';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Color(0xFF0F172A),
      statusBarIconBrightness: Brightness.light,
      statusBarBrightness: Brightness.dark,
    ),
  );
  runApp(const DayInAndDayOutApp());
}

class DayInAndDayOutApp extends StatelessWidget {
  const DayInAndDayOutApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'day in and day out',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorSchemeSeed: const Color(0xFF4F46E5),
        useMaterial3: true,
      ),
      home: const StudyShellPage(),
    );
  }
}

enum ShellPhase { waking, ready, offline, timeoutError }

class StudyShellPage extends StatefulWidget {
  const StudyShellPage({super.key});

  @override
  State<StudyShellPage> createState() => _StudyShellPageState();
}

class _StudyShellPageState extends State<StudyShellPage> {
  late final WebViewController _controller;
  final ImagePicker _imagePicker = ImagePicker();

  ShellPhase _phase = ShellPhase.waking;
  String _statusText = '正在连接云端学习空间…';
  int _elapsedSeconds = 0;
  Timer? _tickTimer;
  bool _isDisposed = false;

  static const String _blobDownloadHookJs = '''
    (function() {
      if (window.__flutterBlobDownloadHooked) return;
      window.__flutterBlobDownloadHooked = true;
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
                    window.NativePdfBridge.postMessage(JSON.stringify({ fileName, base64 }));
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
  ''';

  @override
  void initState() {
    super.initState();
    _initWebView();
    _probeAndBoot();
  }

  @override
  void dispose() {
    _isDisposed = true;
    _tickTimer?.cancel();
    super.dispose();
  }

  void _initWebView() {
    late final PlatformWebViewControllerCreationParams params;
    if (WebViewPlatform.instance is WebKitWebViewPlatform) {
      params = WebKitWebViewControllerCreationParams(
        allowsInlineMediaPlayback: true,
        mediaTypesRequiringUserAction: const <PlaybackMediaTypes>{},
      );
    } else {
      params = const PlatformWebViewControllerCreationParams();
    }

    final controller = WebViewController.fromPlatformCreationParams(params);
    controller
      ..setJavaScriptMode(JavaScriptMode.unrestricted)
      ..setBackgroundColor(const Color(0xFF0F172A))
      ..addJavaScriptChannel(
        'NativePdfBridge',
        onMessageReceived: (JavaScriptMessage message) {
          _handlePdfDownloadMessage(message.message);
        },
      )
      ..setNavigationDelegate(
        NavigationDelegate(
          onNavigationRequest: (NavigationRequest request) {
            final uri = Uri.tryParse(request.url);
            if (uri == null) return NavigationDecision.prevent;
            // 强制只允许 HTTPS 协议（本地 blob/data 除外）
            if (uri.scheme == 'http') {
              return NavigationDecision.prevent;
            }
            return NavigationDecision.navigate;
          },
          onPageFinished: (_) {
            controller.runJavaScript(_blobDownloadHookJs);
          },
          onWebResourceError: (WebResourceError error) {
            if (error.isForMainFrame == true && mounted) {
              setState(() {
                _phase = ShellPhase.offline;
                _statusText = '页面加载中断（${error.description}）';
              });
            }
          },
        ),
      );

    if (controller.platform is AndroidWebViewController) {
      final androidController = controller.platform as AndroidWebViewController;
      androidController.setMediaPlaybackRequiresUserGesture(false);

      // 1. 拦截文件选择与后置相机拍照（兼容 <= 500MB 大 PDF）
      androidController.setOnShowFileSelector((FileSelectorParams params) async {
        final accept = params.acceptTypes.join(',').toLowerCase();
        final wantsCamera = params.isCaptureEnabled &&
            (accept.contains('image') || accept.isEmpty);

        if (wantsCamera) {
          final camStatus = await Permission.camera.request();
          if (!camStatus.isGranted) {
            _showSnack('未授予相机权限，已回退为相册/文件选择');
          } else {
            final XFile? photo = await _imagePicker.pickImage(
              source: ImageSource.camera,
              preferredCameraDevice: CameraDevice.rear,
              imageQuality: 90,
            );
            if (photo != null) {
              return <String>[Uri.file(photo.path).toString()];
            }
            return <String>[];
          }
        }

        // 大 PDF 关键：withData 必须为 false，仅返回本地路径 Uri，避免 500MB 读入 Dart 堆内存
        final FilePickerResult? picked = await FilePicker.platform.pickFiles(
          allowMultiple: params.mode == FileSelectorMode.openMultiple,
          withData: false,
          withReadStream: false,
          type: FileType.any,
        );
        if (picked == null || picked.files.isEmpty) return <String>[];

        return picked.files
            .where((f) => f.path != null)
            .map((f) => Uri.file(f.path!).toString())
            .toList();
      });

      // 2. WebView 内麦克风 / 相机权限桥接与降级提示
      androidController.setOnPlatformPermissionRequest(
        (PlatformWebViewPermissionRequest request) async {
          final statuses = await <Permission>[
            Permission.microphone,
            Permission.camera,
          ].request();

          final micOk = statuses[Permission.microphone]?.isGranted ?? false;
          final camOk = statuses[Permission.camera]?.isGranted ?? false;

          if (micOk || camOk) {
            await request.grant();
          } else {
            await request.deny();
            _showSnack('未开启麦克风权限，可直接使用手机输入法自带语音听写');
          }
        },
      );
    }

    _controller = controller;
  }

  /// 探测 Render 实例健康状态，优雅处理免费版 30~50 秒冷启动
  Future<void> _probeAndBoot() async {
    _tickTimer?.cancel();
    if (!mounted) return;

    setState(() {
      _phase = ShellPhase.waking;
      _elapsedSeconds = 0;
      _statusText = '正在检测网络与唤醒学习服务端…';
    });

    final connectivity = await Connectivity().checkConnectivity();
    if (connectivity.contains(ConnectivityResult.none)) {
      if (!mounted) return;
      setState(() {
        _phase = ShellPhase.offline;
        _statusText = '当前设备处于离线状态，请检查 Wi-Fi 或移动数据';
      });
      return;
    }

    _tickTimer = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted || _phase != ShellPhase.waking) return;
      setState(() {
        _elapsedSeconds += 1;
        if (_elapsedSeconds >= 6) {
          _statusText = '云端实例正在冷启动唤醒中（约需 30–50 秒，已等待 ${_elapsedSeconds}s）…';
        }
      });
    });

    final deadline = DateTime.now().add(const Duration(seconds: 65));
    while (!_isDisposed && DateTime.now().isBefore(deadline)) {
      final ok = await _pingRemoteHealth();
      if (ok) {
        _tickTimer?.cancel();
        if (!mounted) return;
        await _controller.loadRequest(Uri.parse(kRemoteAppUrl));
        setState(() {
          _phase = ShellPhase.ready;
        });
        return;
      }
      await Future<void>.delayed(const Duration(milliseconds: 2500));
    }

    _tickTimer?.cancel();
    if (mounted) {
      setState(() {
        _phase = ShellPhase.timeoutError;
        _statusText = '服务端唤醒超时，可能正在重启或网络异常，请重试';
      });
    }
  }

  Future<bool> _pingRemoteHealth() async {
    final client = HttpClient()..connectionTimeout = const Duration(seconds: 4);
    try {
      final req = await client.getUrl(Uri.parse('$kRemoteAppUrl/api/public-config'));
      final res = await req.close().timeout(const Duration(seconds: 4));
      await res.drain<void>();
      return res.statusCode >= 200 && res.statusCode < 400;
    } catch (_) {
      return false;
    } finally {
      client.close(force: true);
    }
  }

  Future<void> _handlePdfDownloadMessage(String rawJson) async {
    try {
      final decoded = jsonDecode(rawJson) as Map<String, dynamic>;
      final rawName = (decoded['fileName'] as String? ?? 'exam.pdf')
          .replaceAll(RegExp(r'[^a-zA-Z0-9._\-\u4e00-\u9fa5]'), '_');
      final fileName = rawName.toLowerCase().endsWith('.pdf') ? rawName : '$rawName.pdf';
      final bytes = base64Decode(decoded['base64'] as String? ?? '');

      final Directory targetDir = Platform.isAndroid
          ? (await getExternalStorageDirectory()) ?? await getApplicationDocumentsDirectory()
          : await getApplicationDocumentsDirectory();

      final file = File('${targetDir.path}/$fileName');
      await file.writeAsBytes(bytes, flush: true);

      _showSnack('PDF 已保存：$fileName');
      await Share.shareXFiles(<XFile>[XFile(file.path)], text: 'day in and day out 导出文件');
    } catch (e) {
      _showSnack('PDF 保存失败：$e');
    }
  }

  void _showSnack(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(content: Text(message)),
    );
  }

  @override
  Widget build(BuildContext context) {
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (bool didPop, _) async {
        if (didPop) return;
        if (_phase == ShellPhase.ready && await _controller.canGoBack()) {
          await _controller.goBack();
        } else {
          await SystemNavigator.pop();
        }
      },
      child: Scaffold(
        backgroundColor: const Color(0xFF0F172A),
        body: SafeArea(
          child: switch (_phase) {
            ShellPhase.ready => WebViewWidget(controller: _controller),
            ShellPhase.waking => _StatusView(
                title: 'day in and day out',
                subtitle: _statusText,
                showSpinner: true,
                onRetry: _probeAndBoot,
              ),
            ShellPhase.offline || ShellPhase.timeoutError => _StatusView(
                title: '暂时无法连接云端',
                subtitle: _statusText,
                showSpinner: false,
                onRetry: _probeAndBoot,
              ),
          },
        ),
      ),
    );
  }
}

class _StatusView extends StatelessWidget {
  const _StatusView({
    required this.title,
    required this.subtitle,
    required this.showSpinner,
    required this.onRetry,
  });

  final String title;
  final String subtitle;
  final bool showSpinner;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 72,
              height: 72,
              decoration: BoxDecoration(
                color: const Color(0xFF4F46E5),
                borderRadius: BorderRadius.circular(20),
              ),
              alignment: Alignment.center,
              child: const Text(
                'D',
                style: TextStyle(
                  color: Colors.white,
                  fontSize: 32,
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            const SizedBox(height: 20),
            Text(
              title,
              style: const TextStyle(
                color: Color(0xFFF8FAFC),
                fontSize: 22,
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 10),
            Text(
              subtitle,
              textAlign: TextAlign.center,
              style: const TextStyle(
                color: Color(0xFF94A3B8),
                fontSize: 14,
                height: 1.5,
              ),
            ),
            const SizedBox(height: 24),
            if (showSpinner)
              const CircularProgressIndicator(color: Color(0xFF818CF8))
            else
              FilledButton(
                onPressed: onRetry,
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFF4F46E5),
                  padding: const EdgeInsets.symmetric(horizontal: 28, vertical: 14),
                ),
                child: const Text('重新连接并唤醒'),
              ),
          ],
        ),
      ),
    );
  }
}
