import com.github.triplet.gradle.androidpublisher.ReleaseStatus
import io.gitlab.arturbosch.detekt.Detekt
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.detekt)
    alias(libs.plugins.play.publisher)
}

// SHEETS_URL, SHEETS_SECRET and MAPS_API_KEY come from local.properties (never committed) and land
// in BuildConfig. Missing keys become empty strings so a fresh checkout still builds.
val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

fun secret(name: String): String = localProperties.getProperty(name)?.trim().orEmpty()

/**
 * Every commit is a version: the commit count is the versionCode, so a published build is always
 * newer than the one before it and the phones' update check can simply compare numbers.
 */
val commitCount: Int = providers.exec { commandLine("git", "rev-list", "--count", "HEAD") }
    .standardOutput.asText.map { it.trim().toIntOrNull() ?: 1 }.getOrElse(1)
val commitHash: String = providers.exec { commandLine("git", "rev-parse", "--short", "HEAD") }
    .standardOutput.asText.map { it.trim() }.getOrElse("")

fun javaString(value: String): String = "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

android {
    namespace = "com.pat.app.holidayplanner"
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = "com.pat.app.holidayplanner"
        minSdk = 28
        targetSdk = 36
        versionCode = commitCount
        versionName = "1.$commitCount ($commitHash)"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        buildConfigField("String", "SHEETS_URL", javaString(secret("SHEETS_URL")))
        // The Web client ID people sign in to with Google. With one set, the app carries no shared
        // password at all: every phone has a session of its own, so the password stays on this PC.
        val googleClientId = secret("GOOGLE_CLIENT_ID")
        buildConfigField("String", "GOOGLE_CLIENT_ID", javaString(googleClientId))
        buildConfigField(
            "String",
            "SHEETS_SECRET",
            javaString(if (googleClientId.isBlank()) secret("SHEETS_SECRET") else ""),
        )
        buildConfigField("String", "MAPS_API_KEY", javaString(secret("MAPS_API_KEY")))
        // The Cloudflare Worker that stores photos (tools/mcp). Blank falls back to Drive via Apps Script.
        buildConfigField("String", "PHOTOS_URL", javaString(secret("PHOTOS_URL")))
        manifestPlaceholders["MAPS_API_KEY"] = secret("MAPS_API_KEY")
        // Invitation links are addresses on the backend, which the app offers to open itself.
        manifestPlaceholders["BACKEND_HOST"] =
            runCatching { project.uri(secret("SHEETS_URL")).host }.getOrNull() ?: "backend.invalid"
    }

    // Release signing is configured only when a keystore is named in local.properties. Without one
    // the release build is simply unsigned, so a fresh checkout still builds without secrets.
    signingConfigs {
        val keystore = secret("RELEASE_KEYSTORE")
        if (keystore.isNotBlank()) {
            create("release") {
                storeFile = file(keystore)
                storePassword = secret("RELEASE_STORE_PASSWORD")
                keyAlias = secret("RELEASE_KEY_ALIAS")
                keyPassword = secret("RELEASE_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        // A separate app beside the one from Google Play, so changes can be tried on a phone that
        // keeps its Play copy. Same account and data; it needs its own Android OAuth client
        // (package com.pat.app.holidayplanner.dev, debug SHA-1) for sign-in to work.
        debug {
            applicationIdSuffix = ".dev"
        }
        release {
            signingConfig = signingConfigs.findByName("release")
            optimization {
                enable = false
            }
        }
        // For Google Play, the same as the release; kept so the command stays the same:
        // `.\gradlew.bat :app:bundlePlay` makes app/build/outputs/bundle/play/app-play.aab.
        create("play") {
            initWith(getByName("release"))
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }
    testOptions {
        // android.util.Log has no implementation on the JVM; returning defaults keeps logging
        // statements out of the way of plain unit tests.
        unitTests.isReturnDefaultValues = true
    }
    // The one variant that goes to Google Play; see the play block below.
    playConfigs {
        register("play") {
            enabled.set(true)
        }
    }
}

/**
 * Uploading to Google Play: `.\gradlew.bat :app:publishPlayBundle` builds the play bundle and sends
 * it to the closed test. There is no key file: Google's own sign-in on this PC
 * (`gcloud auth application-default login`) stands in for the service account named in
 * PLAY_SERVICE_ACCOUNT, which Play Console lets release to testing tracks. Only the play build
 * type is published, so the same version is never uploaded twice.
 */
play {
    enabled.set(false)
    useApplicationDefaultCredentials = true
    secret("PLAY_SERVICE_ACCOUNT").takeIf { it.isNotBlank() }?.let { impersonateServiceAccount = it }
    track.set(secret("PLAY_TRACK").ifBlank { "alpha" })
    releaseStatus.set(ReleaseStatus.COMPLETED)
    defaultToAppBundles.set(true)
}

// Room writes each schema version to app/schemas, which is committed: migrations are worked out,
// and tested, against the versions phones may still have.
ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
}

detekt {
    buildUponDefaultConfig = true
    config.setFrom(rootProject.file("config/detekt/detekt.yml"))
}

tasks.withType<Detekt>().configureEach {
    jvmTarget = "11"
    reports {
        html.required.set(true)
        xml.required.set(false)
        txt.required.set(false)
        sarif.required.set(false)
        md.required.set(false)
    }
}

// Detekt runs on every compile.
tasks.named("preBuild") {
    dependsOn("detekt")
}

// The claude.ai connector (tools/mcp) checks itself against the same contract as the app's
// SheetContractTest, so the unit tests cover both sides. Skipped where Node is not installed.
val connectorContractTest = tasks.register<Exec>("connectorContractTest") {
    description = "Checks the claude.ai connector against tools/mcp/contract.json."
    workingDir = rootDir
    commandLine("node", "--test", "tools/mcp/contract.test.mjs", "tools/mcp/backend.test.mjs")
    onlyIf("Node is installed") {
        runCatching { ProcessBuilder("node", "--version").start().waitFor() == 0 }.getOrDefault(false)
    }
}
tasks.matching { it.name == "testDebugUnitTest" }.configureEach { dependsOn(connectorContractTest) }

dependencies {
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.extended)
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.viewmodel.navigation3)
    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)
    implementation(libs.reorderable)
    implementation(libs.places)
    implementation(libs.maps.compose)
    implementation(libs.play.services.location)
    implementation(libs.kotlinx.coroutines.play.services)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play.services.auth)
    implementation(libs.googleid)
    implementation(libs.install.referrer)
    // Play's in-app updates; only the play build asks (data/update/PlayUpdates.kt).
    implementation(libs.play.app.update)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)

    implementation(platform(libs.koin.bom))
    implementation(libs.koin.android)
    implementation(libs.koin.androidx.compose)

    implementation(libs.ktor.client.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.kotlinx.serialization.json)

    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    ksp(libs.androidx.room.compiler)
    implementation(libs.androidx.work.runtime.ktx)
    implementation(libs.androidx.datastore.preferences)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.ktor.client.mock)
    testImplementation(platform(libs.koin.bom))
    testImplementation(libs.koin.test)
    // Koin's module verification reflects over constructors; pin reflect to our Kotlin version.
    testImplementation(libs.kotlin.reflect)
    // An in-memory Room database on the JVM, so the SQL behind the screens is tested, not just compiled.
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.androidx.work.testing)
    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
    debugImplementation(libs.androidx.compose.ui.tooling)
}
