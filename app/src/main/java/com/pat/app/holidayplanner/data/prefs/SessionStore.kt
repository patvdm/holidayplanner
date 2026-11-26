package com.pat.app.holidayplanner.data.prefs

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.pat.app.holidayplanner.BuildConfig
import com.pat.app.holidayplanner.domain.Circle
import com.pat.app.holidayplanner.domain.Circles
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map

private val Context.sessionDataStore: DataStore<Preferences> by preferencesDataStore(name = "holiday_planner_session")

/**
 * Whether this build signs people in with Google. A build without a client ID is the older kind,
 * where everyone shares one password and picks a name.
 */
val signInEnabled: Boolean get() = BuildConfig.GOOGLE_CLIENT_ID.isNotBlank()

/** Who is signed in on this phone, as the backend last described them. */
data class SignedInAccount(val name: String, val email: String)

/**
 * The signed-in session: the token the backend gave this phone, who it belongs to, the circles they
 * are in, and which of those new things go into. Kept apart from the other preferences so signing
 * out can drop all of it in one go.
 */
class SessionStore(context: Context) {
    private val store = context.sessionDataStore

    /** Blank when nobody is signed in. */
    val token: Flow<String> = store.data.map { it[KEY_TOKEN].orEmpty() }

    val account: Flow<SignedInAccount?> = store.data.map { prefs ->
        prefs[KEY_TOKEN]?.takeIf(String::isNotBlank)?.let {
            SignedInAccount(name = prefs[KEY_NAME].orEmpty(), email = prefs[KEY_EMAIL].orEmpty())
        }
    }

    val circles: Flow<List<Circle>> = store.data.map { Circles.parse(it[KEY_CIRCLES]) }

    /**
     * The circle new countries and trips go into: the one last picked, while the person is still
     * in it, else their first. Blank only when there are no circles, as in a build without sign-in.
     */
    val activeCircleId: Flow<String> = store.data.map { prefs ->
        val mine = Circles.parse(prefs[KEY_CIRCLES]).map(Circle::id)
        prefs[KEY_ACTIVE_CIRCLE]?.takeIf { it in mine } ?: mine.firstOrNull().orEmpty()
    }

    /**
     * The circle something shared from another app goes into, for as long as the share sheet is
     * open. Never saved: picking a circle there leaves the app's own choice alone.
     */
    val sharingTo = MutableStateFlow<String?>(null)

    /**
     * The circle the lists show: the one last picked while the person is still in it, else the one
     * new things go into. Blank only when there are no circles. (Showing every circle at once was
     * taken out as confusing for newcomers; a phone that had it chosen falls back here.)
     */
    val viewCircleId: Flow<String> = store.data.map { prefs ->
        val mine = Circles.parse(prefs[KEY_CIRCLES]).map(Circle::id)
        prefs[KEY_VIEW_CIRCLE]?.takeIf { it in mine }
            ?: prefs[KEY_ACTIVE_CIRCLE]?.takeIf { it in mine }
            ?: mine.firstOrNull().orEmpty()
    }

    /** The code of an invitation link that opened the app and has not been acted on yet. */
    val pendingJoin: Flow<String> = store.data.map { it[KEY_PENDING_JOIN].orEmpty() }

    suspend fun signedIn(token: String, account: SignedInAccount, circlesJson: String) {
        store.edit { prefs ->
            prefs[KEY_TOKEN] = token
            prefs[KEY_NAME] = account.name
            prefs[KEY_EMAIL] = account.email
            prefs[KEY_CIRCLES] = circlesJson
        }
    }

    /** The backend's latest word on which circles this person is in. */
    suspend fun setCircles(circlesJson: String) {
        store.edit { it[KEY_CIRCLES] = circlesJson }
    }

    /** Narrows the lists to one circle, which is then also where new things go. */
    suspend fun show(circleId: String) {
        store.edit { prefs ->
            prefs[KEY_ACTIVE_CIRCLE] = circleId
            prefs[KEY_VIEW_CIRCLE] = circleId
        }
    }

    suspend fun setPendingJoin(code: String) {
        store.edit { it[KEY_PENDING_JOIN] = code }
    }

    suspend fun clear() {
        store.edit { it.clear() }
    }

    private companion object {
        val KEY_TOKEN = stringPreferencesKey("token")
        val KEY_NAME = stringPreferencesKey("name")
        val KEY_EMAIL = stringPreferencesKey("email")
        val KEY_CIRCLES = stringPreferencesKey("circles")
        val KEY_ACTIVE_CIRCLE = stringPreferencesKey("active_circle")
        val KEY_VIEW_CIRCLE = stringPreferencesKey("view_circle")
        val KEY_PENDING_JOIN = stringPreferencesKey("pending_join")
    }
}
