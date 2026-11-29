// dsh-memo Android 壳 —— 工程入口
// 只有一个 :app 模块，没有第三方 SDK，不依赖 npm/Capacitor。
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "dsh-memo-android"
include(":app")
