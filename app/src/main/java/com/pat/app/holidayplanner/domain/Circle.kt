package com.pat.app.holidayplanner.domain

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Someone in a circle. [userId] is their row in Users, the id their additions carry as createdBy. */
data class CircleMember(val userId: String, val name: String, val isMe: Boolean)

/**
 * A shared space: everything saved belongs to exactly one, and everyone in it sees and edits the
 * same plans. The backend decides who is in which; the phone only keeps the last list it was given.
 */
data class Circle(val id: String, val name: String, val members: List<CircleMember>)

object Circles {

    /** The backend's list as it arrives, `[{id, name, members: [{userId, name, me}]}]`. Rubbish reads as none. */
    fun parse(json: String?): List<Circle> {
        if (json.isNullOrBlank()) return emptyList()
        val array = runCatching { Json.parseToJsonElement(json) as? JsonArray }.getOrNull()
        return array.orEmpty().mapNotNull { it.toCircle() }
    }

    private fun JsonElement.toCircle(): Circle? {
        val circle = this as? JsonObject ?: return null
        val id = circle.text("id")
        if (id.isEmpty()) return null
        val members = (circle["members"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.map { member ->
            CircleMember(userId = member.text("userId"), name = member.text("name"), isMe = member.text("me") == "true")
        }
        return Circle(id = id, name = circle.text("name"), members = members)
    }

    private fun JsonObject.text(key: String): String = (this[key] as? JsonPrimitive)?.content.orEmpty()

    private fun JsonArray?.orEmpty(): List<JsonElement> = this ?: emptyList()
}
