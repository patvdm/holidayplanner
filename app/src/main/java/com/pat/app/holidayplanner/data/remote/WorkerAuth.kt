package com.pat.app.holidayplanner.data.remote

import com.pat.app.holidayplanner.BuildConfig
import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.prefs.signInEnabled
import kotlinx.coroutines.flow.first

/**
 * How the app proves itself to the Worker's photo store and update channel. A build with sign-in
 * sends the phone's own session, so it carries no shared password at all; an older kind of build
 * sends the PHOTOS_TOKEN from local.properties.
 */
class WorkerAuth(private val session: SessionStore) {

    private val token = BuildConfig.PHOTOS_TOKEN.trim()

    /** Whether there is any way to sign the requests, before knowing if someone is signed in. */
    val isConfigured: Boolean get() = signInEnabled || token.isNotEmpty()

    /** The Authorization header to send, or null while nobody is signed in. */
    suspend fun header(): String? =
        if (signInEnabled) {
            session.token.first().takeIf(String::isNotBlank)?.let { "Session $it" }
        } else {
            token.takeIf(String::isNotEmpty)?.let { "Bearer $it" }
        }
}
