package com.pat.app.holidayplanner.domain

import org.junit.Assert.assertEquals
import org.junit.Test

class CirclesTest {

    @Test
    fun `the backend's list is read with its members`() {
        val json = """
            [{"id":"home","name":"Home","members":[
                {"userId":"u1","name":"Pat","me":true},{"userId":"u2","name":"Anna","me":false}]},
             {"id":"c2","name":"Slovenia","members":[]}]
        """.trimIndent()
        assertEquals(
            listOf(
                Circle(
                    id = "home",
                    name = "Home",
                    members = listOf(CircleMember("u1", "Pat", isMe = true), CircleMember("u2", "Anna", isMe = false)),
                ),
                Circle(id = "c2", name = "Slovenia", members = emptyList()),
            ),
            Circles.parse(json),
        )
    }

    @Test
    fun `nothing, rubbish and entries without an id all read as no circles`() {
        assertEquals(emptyList<Circle>(), Circles.parse(null))
        assertEquals(emptyList<Circle>(), Circles.parse(""))
        assertEquals(emptyList<Circle>(), Circles.parse("not json"))
        assertEquals(emptyList<Circle>(), Circles.parse("""{"id":"x"}"""))
        assertEquals(emptyList<Circle>(), Circles.parse("""[{"name":"No id"}, 7]"""))
    }
}
