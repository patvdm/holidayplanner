package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.local.SyncMeta
import com.pat.app.holidayplanner.data.local.UserEntity
import com.pat.app.holidayplanner.domain.Circle
import com.pat.app.holidayplanner.domain.CircleMember
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AuthorsTest {

    private val shared = Circle(
        id = "trip",
        name = "CrisPat",
        members = listOf(
            CircleMember(userId = "pat", name = "Pat vd Merwe", isMe = true),
            CircleMember(userId = "cris", name = "Cristen van der Merwe", isMe = false),
        ),
    )
    private val alone = Circle(id = "mine", name = "Just me", members = listOf(CircleMember("pat", "Pat", true)))
    private val names = AuthorNames.from(
        users = listOf(UserEntity(meta("old", circle = "").copy(id = "old"), name = "Old Friend")),
        circles = listOf(shared, alone),
        me = "pat",
    )

    @Test
    fun `a shared circle names who added each row by first name, and you as you`() {
        assertEquals(Author(name = "Cristen", isMe = false), names.of(meta("cris", circle = "trip")))
        assertEquals(true, names.of(meta("pat", circle = "trip"))?.isMe)
    }

    @Test
    fun `a circle of one names nobody, nor does an unknown person`() {
        assertNull(names.of(meta("pat", circle = "mine")))
        assertNull(names.of(meta("stranger", circle = "trip")))
    }

    @Test
    fun `someone who left is still named from their Users row`() {
        assertEquals(Author(name = "Old", isMe = false), names.of(meta("old", circle = "trip")))
    }

    private fun meta(by: String, circle: String) = SyncMeta(
        id = "row-$by",
        createdAt = 1,
        createdBy = by,
        updatedAt = 1,
        updatedBy = by,
        syncedAt = 0,
        deleted = false,
        dirty = false,
        circleId = circle,
    )
}
