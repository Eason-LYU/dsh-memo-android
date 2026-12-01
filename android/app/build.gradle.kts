import java.io.FileInputStream
import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// 有 keystore.properties 就用正式签名，没有就用 debug 签名（自用可装，但不能稳定升级）
val ksPropsFile = rootProject.file("keystore.properties")
val ks: Properties? = if (ksPropsFile.exists()) {
    Properties().apply { FileInputStream(ksPropsFile).use { load(it) } }
} else null

android {
    namespace = "io.github.easonlyu.memo"
    compileSdk = 34

    defaultConfig {
        applicationId = "io.github.easonlyu.memo"
        minSdk = 26          // Android 8.0
        targetSdk = 34
        // Android 版独立版本线（网页版 iOS PWA 冻结在 1.65，不再同步）
        // 与 mobile/index.html 的 APP_VER 同步：2.8 -> versionCode 208
        versionCode = 208
        versionName = "2.8"
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (ks != null) {
            create("release") {
                storeFile = rootProject.file(ks.getProperty("storeFile"))
                storePassword = ks.getProperty("storePassword")
                keyAlias = ks.getProperty("keyAlias")
                keyPassword = ks.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false      // 只包一个 WebView，不混淆，排障方便
            isShrinkResources = false
            signingConfig = if (ks != null) {
                signingConfigs.getByName("release")
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
        debug {
            applicationIdSuffix = ".debug"   // 与正式包可共存，方便对照测试
        }
    }

    // 关键：资源不复制，直接把 ../../mobile 当成 assets 根目录（Android 版专属前端）
    // app/ 是 iOS 网页版，已冻结在 1.65，不再进 APK
    sourceSets {
        getByName("main") {
            assets.srcDirs("src/main/assets", "../../mobile")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
}
