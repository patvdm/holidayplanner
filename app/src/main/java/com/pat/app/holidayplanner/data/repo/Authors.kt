package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.local.SyncMeta
import com.pat.app.holidayplanner.data.local.UserEntity
import com.pat.app.holidayplanner.domain.Circle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

private const val STOP_TIMEOUT_MS = 5_000L

/** Who added something, as a row shows it: a first name, or "you". */
data class Author(val name: String, val isMe: Boolean)

/**
 * Everyone the phone knows a name for, and which circles are shared. Only rows in a circle with
 * someone else in it name who added them: in a circle of one it could only ever be you.
 */
data class AuthorNames(
    val names: Map<String, String> = emptyMap(),
    val sharedCircles: Set<String> = emptySet(),
    val me: String? = null,
) {
    fun of(meta: SyncMeta): Author? = when {
        meta.circleId !in sharedCircles || meta.createdBy.isBlank() -> null
        meta.createdBy == me -> Author(name = names[me].orEmpty(), isMe = true)
        else -> names[meta.createdBy]?.let { Author(name = it.firstName(), isMe = false) }
    }

    companion object {
        fun from(users: List<UserEntity>, circles: List<Circle>, me: String?): AuthorNames {
            // The circle's member list is the freshest name; the Users row covers someone who has left.
            val names = users.associate { it.meta.id to it.name } +
                circles.flatMap { it.members }.filter { it.name.isNotBlank() }.associate { it.userId to it.name }
            return AuthorNames(
                names = names.filterValues { it.isNotBlank() },
                sharedCircles = circles.filter { it.members.size > 1 }.map { it.id }.toSet(),
                me = me,
            )
        }

        /** "Cristen van der Merwe" is "Cristen" on a crowded row. */
        private fun String.firstName(): String = trim().substringBefore(' ').ifBlank { trim() }
    }
}

/** Shared by every list on screen, so a hundred rows ask the database once, not a hundred times. */
class Authors(users: UserRepository, circles: CircleRepository) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

    val names: StateFlow<AuthorNames> =
        combine(users.observeUsers(), circles.circles, users.currentUserId) { all, inCircles, me ->
            AuthorNames.from(all, inCircles, me)
        }.stateIn(scope, SharingStarted.WhileSubscribed(STOP_TIMEOUT_MS), AuthorNames())
}
