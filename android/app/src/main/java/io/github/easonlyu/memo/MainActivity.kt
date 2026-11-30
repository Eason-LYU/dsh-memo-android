package io.github.easonlyu.memo

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.webkit.WebViewAssetLoader
import java.io.IOException

/**
 * 阿蓝 · Android 壳
 *
 * 只有一个 WebView，页面来自 app/ 目录（经 assets.srcDirs 直接指向 ../../app），
 * 通过 WebViewAssetLoader 用 https://appassets.androidplatform.net/assets/ 加载：
 *   - 保住 secure context（麦克风才可用）
 *   - origin 固定，localStorage 里的 API Key / PAT 不随版本变化丢失
 *
 * 原生部分只有四件事：文件选择器、麦克风授权、返回键、JS 桥（告诉页面「你在原生壳里」）。
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var micRequest: PermissionRequest? = null

    private val assetLoader: WebViewAssetLoader by lazy {
        WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", MjsAwareAssetsHandler(this))
            .build()
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        webView = WebView(this)
        setContentView(webView)

        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            textZoom = 100
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportZoom(false)
            builtInZoomControls = false
            allowFileAccess = false
            allowContentAccess = true
        }

        webView.addJavascriptInterface(NativeBridge(), "dshNative")

        webView.webViewClient = object : WebViewClient() {
            // 所有 /assets/ 请求都由 AssetLoader 从 APK 内取，不走网络
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? = assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest,
            ): Boolean {
                if (request.url.host == HOST) return false
                // 外部链接交给系统浏览器，不在壳里把用户带走
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, request.url)) }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            // getUserMedia 在 WebView 里必须显式放行，否则 Promise 直接 reject
            override fun onPermissionRequest(request: PermissionRequest?) {
                val req = request ?: return
                // 只放行自己的页面，别给任意 iframe/导航页开麦克风
                val fromOwnPage = req.origin?.host == HOST
                val wantsAudio = req.resources.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
                if (!fromOwnPage || !wantsAudio) {
                    req.deny()
                    return
                }
                val granted = ContextCompat.checkSelfPermission(
                    this@MainActivity, Manifest.permission.RECORD_AUDIO,
                ) == PackageManager.PERMISSION_GRANTED
                if (!granted) {
                    micRequest = req
                    ActivityCompat.requestPermissions(
                        this@MainActivity, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC,
                    )
                    return
                }
                req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            }

            // 注意参数顺序：webView, filePathCallback, fileChooserParams（写反会编译不过）
            override fun onShowFileChooser(
                view: WebView?,
                cb: ValueCallback<Array<Uri>>?,
                params: WebChromeClient.FileChooserParams?,
            ): Boolean {
                if (cb == null) return false
                fileCallback?.onReceiveValue(null)
                fileCallback = cb
                // createIntent() 会带上 accept 与 multiple；个别 ROM 上会抛，兜底成 */*
                val intent = runCatching { params?.createIntent() }.getOrNull()
                    ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(
                            Intent.EXTRA_ALLOW_MULTIPLE,
                            params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE,
                        )
                    }
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(intent, REQ_FILE)
                    true
                } catch (e: ActivityNotFoundException) {
                    fileCallback = null
                    false
                }
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = goBackOrExit()
        })

        if (savedInstanceState == null) webView.loadUrl(START_URL)
        else webView.restoreState(savedInstanceState)
    }

    /**
     * 返回键：先让页面收弹层（.sheet.open / #drawer.open / 收起键盘），
     * 页面说「收不动」才退出 App。否则一按返回就直接退出，抽屉还开着。
     */
    private fun goBackOrExit() {
        webView.evaluateJavascript(BACK_JS) { raw ->
            val result = raw?.trim()?.trim('"') ?: ""
            if (result != "handled") finish()
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == REQ_FILE) {
            val cb = fileCallback ?: return
            fileCallback = null
            if (resultCode != RESULT_OK || data == null) {
                notifyPick(-1)          // 用户取消 / 没数据
                cb.onReceiveValue(null)
                return
            }
            val clip = data.clipData
            val uris: Array<Uri>? = when {
                clip != null -> (0 until clip.itemCount)
                    .mapNotNull { clip.getItemAt(it).uri }
                    .toTypedArray()
                    .takeIf { it.isNotEmpty() }
                data.data != null -> arrayOf(data.data!!)
                else -> null
            }
            notifyPick(uris?.size ?: 0)  // 让页面知道选择器到底交回来几个文件
            cb.onReceiveValue(uris)
            return
        }
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
    }

    /** 把文件选择器的结果回报给页面，用于区分「选择器没打开/被取消」和「页面没收到」 */
    private fun notifyPick(count: Int) {
        webView.evaluateJavascript("try{window.__pick&&window.__pick($count)}catch(e){}", null)
    }

    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_MIC) return
        val req = micRequest ?: return
        micRequest = null
        if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
            req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
        } else {
            req.deny()
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        fileCallback?.onReceiveValue(null)
        fileCallback = null
        micRequest?.deny()
        micRequest = null
        webView.removeJavascriptInterface("dshNative")
        webView.destroy()
        super.onDestroy()
    }

    /**
     * AssetsPathHandler 按扩展名猜 MIME，而 .mjs 不一定被识别成 JS。
     * 页面里有 import('./vendor/pdf/pdf.min.mjs')，MIME 不对会被当成模块加载失败。
     */
    private class MjsAwareAssetsHandler(private val ctx: Context) : WebViewAssetLoader.PathHandler {
        private val inner = WebViewAssetLoader.AssetsPathHandler(ctx)

        override fun handle(path: String): WebResourceResponse? {
            val resp = inner.handle(path) ?: return null
            if (!path.endsWith(".mjs", ignoreCase = true)) return resp
            val stream = resp.data ?: return resp
            return try {
                WebResourceResponse("text/javascript", "UTF-8", stream)
            } catch (e: IOException) {
                resp
            }
        }
    }

    /** 给页面用的最小桥：只回答「我是不是装在原生壳里」，不做任何特权操作 */
    class NativeBridge {
        @JavascriptInterface
        fun isNative(): Boolean = true

        @JavascriptInterface
        fun appVersion(): String = BuildConfig.VERSION_NAME
    }

    companion object {
        private const val HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://$HOST/assets/index.html"
        private const val REQ_FILE = 1001
        private const val REQ_MIC = 1002

        private val BACK_JS = """
            (function () {
              var s = document.querySelector('.sheet.open');
              if (s) { s.classList.remove('open'); return 'handled'; }
              var d = document.getElementById('drawer');
              if (d && d.classList.contains('open')) { d.classList.remove('open'); return 'handled'; }
              var a = document.activeElement;
              if (a && /^(INPUT|TEXTAREA)$/.test(a.tagName)) { a.blur(); return 'handled'; }
              return 'exit';
            })()
        """.trimIndent()
    }
}
