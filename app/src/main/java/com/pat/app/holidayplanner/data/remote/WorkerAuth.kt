package com.pat.app.holidayplanner.data.remote

import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.prefs.signInEnabled
import kotlinx.coroutines.flow.first

/** How the app proves itself to the Worker's photo store: with the phone's own sign-in session. */
class WorkerAuth(private val session: SessionStore) {

    /** Whether there is any way to sign the requests, before knowing if someone is signed in. */
    val isConfigured: Boolean get() = signInEnabled

    /** The Authorization header to send, or null while nobody is signed in. */
    suspend fun header(): String? =
        session.token.first().takeIf(String::isNotBlank)?.let { "Session $it" }
}
