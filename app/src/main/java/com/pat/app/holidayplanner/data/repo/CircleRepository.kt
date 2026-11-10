package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.prefs.SessionStore
import com.pat.app.holidayplanner.data.remote.SheetsApi
import com.pat.app.holidayplanner.domain.Circle
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first

/** An invitation to hand to somebody: the link to send, and the code it stands for. */
data class Invitation(val link: String, val code: String, val circleName: String)

/**
 * The circles the signed-in person is in. The backend owns the list; every call here comes back
 * with the list as it is afterwards, which the session keeps. Joining, making or leaving a circle
 * is followed by a sync, since it changes which rows this phone should hold.
 */
class CircleRepository(
    private val api: SheetsApi,
    private val session: SessionStore,
    private val writer: LocalWriter,
) {

    val circles: Flow<List<Circle>> = session.circles

    /** The one circle the lists are narrowed to; blank when they show every circle together. */
    val shown: Flow<String> = session.viewCircleId

    /** Where a new country or trip goes. */
    val active: Flow<String> = session.activeCircleId

    /** Narrows the lists to [circleId], which also becomes where new things go. */
    suspend fun show(circleId: String) = session.show(circleId)

    suspend fun showAll() = session.showAll()

    suspend fun refresh(): Result<Unit> = api.circleCall("circles").map { }

    suspend fun create(name: String): Result<Unit> =
        api.circleCall("createCircle", mapOf("name" to name.trim())).map { answer ->
            answer["circleId"]?.takeIf(String::isNotBlank)?.let { session.show(it) }
        }

    suspend fun rename(circleId: String, name: String): Result<Unit> =
        api.circleCall("renameCircle", mapOf("circleId" to circleId, "name" to name.trim())).map { }

    suspend fun leave(circleId: String): Result<Unit> =
        api.circleCall("leaveCircle", mapOf("circleId" to circleId)).map { writer.requestSync() }

    suspend fun invite(circle: Circle): Result<Invitation> =
        api.circleCall("invite", mapOf("circleId" to circle.id)).map { answer ->
            Invitation(link = answer["link"].orEmpty(), code = answer["code"].orEmpty(), circleName = circle.name)
        }

    /** Joins the circle [code] invites to, and answers with its name. */
    suspend fun join(code: String): Result<String> =
        api.circleCall("join", mapOf("code" to code.trim())).map { answer ->
            val joined = answer["circleId"].orEmpty()
            if (joined.isNotBlank()) session.show(joined)
            writer.requestSync()
            session.circles.first().firstOrNull { it.id == joined }?.name.orEmpty()
        }
}
