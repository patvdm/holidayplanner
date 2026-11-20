package com.pat.app.holidayplanner.data.share

import android.content.Context
import android.util.Log
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerClient.InstallReferrerResponse
import com.android.installreferrer.api.InstallReferrerStateListener
import com.pat.app.holidayplanner.data.prefs.SessionStore
import kotlinx.coroutines.suspendCancellableCoroutine
import java.net.URLDecoder
import kotlin.coroutines.resume

private const val TAG = "InstallInvitation"
private const val PREFS = "install_invitation"
private const val KEY_CHECKED = "checked"

/**
 * The invitation someone followed to install the app. The invitation page sends them to Google
 * Play with `referrer=join=<code>`, and Play hands that back to the app once, after installing.
 * So a friend who installs from an invitation lands in the circle without tapping the link again.
 */
class InstallInvitation(private val context: Context, private val session: SessionStore) {

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Looks once per install. Left to try again only when Play could not be reached. */
    suspend fun checkOnce() {
        if (prefs.getBoolean(KEY_CHECKED, false)) return
        val answer = readReferrer() ?: return
        prefs.edit().putBoolean(KEY_CHECKED, true).apply()
        invitationCode(answer)?.let {
            Log.i(TAG, "installed from an invitation")
            session.setPendingJoin(it)
        }
    }

    /** The referrer Play kept, "" when there is none to be had, or null to try again later. */
    private suspend fun readReferrer(): String? = suspendCancellableCoroutine { done ->
        val client = InstallReferrerClient.newBuilder(context).build()
        val listener = object : InstallReferrerStateListener {
            override fun onInstallReferrerSetupFinished(code: Int) {
                val result = when (code) {
                    InstallReferrerResponse.OK ->
                        runCatching { client.installReferrer.installReferrer.orEmpty() }.getOrNull()
                    // Not installed from Play (adb, the update channel), or a Play too old to say.
                    InstallReferrerResponse.FEATURE_NOT_SUPPORTED, InstallReferrerResponse.DEVELOPER_ERROR -> ""
                    else -> null
                }
                client.endConnection()
                if (done.isActive) done.resume(result)
            }

            override fun onInstallReferrerServiceDisconnected() {
                if (done.isActive) done.resume(null)
            }
        }
        runCatching { client.startConnection(listener) }.onFailure { if (done.isActive) done.resume("") }
        done.invokeOnCancellation { client.endConnection() }
    }
}

/** The invitation code in a Play referrer such as `join=AB12CD34`, or null when there is none. */
fun invitationCode(referrer: String): String? =
    referrer.split('&')
        .map { it.split('=', limit = 2) }
        .firstOrNull { it.size == 2 && it[0] == "join" }
        ?.let { URLDecoder.decode(it[1], Charsets.UTF_8.name()).uppercase().filter(Char::isLetterOrDigit) }
        ?.takeIf { it.isNotEmpty() }
