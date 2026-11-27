package com.pat.app.holidayplanner.ui.components

import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class NotesLinksTest {

    private fun links(text: String) = webAddresses(text).map { it.third }

    @Test
    fun `addresses with and without https open as web pages`() {
        assertEquals(
            listOf("https://www.tui.nl/reisadvies", "https://transavia.com"),
            links("See https://www.tui.nl/reisadvies, and check in at transavia.com."),
        )
    }

    @Test
    fun `an e-mail address and plain sentences are not links`() {
        assertEquals(emptyList<String>(), links("Mail info@circledivers.com. Costs €86.40 pp, sea ~26°C."))
    }
}
