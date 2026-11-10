package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.local.SyncStateEntity
import com.pat.app.holidayplanner.data.local.dao.SyncStateDao
import com.pat.app.holidayplanner.data.prefs.AppPreferences
import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.prefs.SignedInAccount
import com.pat.app.holidayplanner.data.remote.SheetsApi
import kotlinx.coroutines.flow.first

/**
 * Signing in with Google. The phone hands Google's token to the backend, which answers with a
 * session for this phone, who the person is, and the circles they are in.
 */
class AccountRepository(
    private val api: SheetsApi,
    private val session: SessionStore,
    private val prefs: AppPreferences,
    private val syncState: SyncStateDao,
    private val writer: LocalWriter,
) {

    /**
     * The name this phone was using before sign-in existed goes along, so the backend can keep an
     * owner the same person they already were. Afterwards everything is fetched afresh, because
     * what this phone holds may be somebody else's, or nothing at all.
     */
    suspend fun signIn(idToken: String): Result<Unit> =
        api.signIn(idToken, earlierUserId = prefs.currentUserId.first().orEmpty()).map { signedIn ->
            syncState.upsert(SyncStateEntity(lastServerTime = 0))
            session.signedIn(
                token = signedIn.session,
                account = SignedInAccount(name = signedIn.name, email = signedIn.email),
                circlesJson = signedIn.circlesJson,
            )
            prefs.setCurrentUserId(signedIn.userId)
            writer.requestSync()
        }
}
