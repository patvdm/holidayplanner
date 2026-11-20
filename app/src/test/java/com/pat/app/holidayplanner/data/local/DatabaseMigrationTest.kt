package com.pat.app.holidayplanner.data.local

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.pat.app.holidayplanner.data.local.AppDatabase.Companion.withMigrations
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File

/**
 * Every schema a phone may still have, built from the files Room exported, opens in the current
 * app without losing what was in it. A version raised without a way forward fails here, rather
 * than on a phone with unsynced edits.
 */
@RunWith(RobolectricTestRunner::class)
class DatabaseMigrationTest {

    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun theCurrentVersionHasItsSchemaExported() {
        assertTrue(
            "app/schemas has no $DATABASE_VERSION.json; build once and commit it",
            schemaFile(DATABASE_VERSION).isFile,
        )
    }

    @Test
    fun everyKeptVersionOpensWithItsRowsStillThere() {
        for (version in FIRST_MIGRATED_VERSION..DATABASE_VERSION) {
            val name = "migration-$version.db"
            context.deleteDatabase(name)
            createFromSchema(context.getDatabasePath(name), version)

            val database = Room.databaseBuilder(context, AppDatabase::class.java, name)
                .withMigrations()
                .allowMainThreadQueries()
                .build()
            val rows = database.openHelper.readableDatabase.query("SELECT COUNT(*) FROM sync_state").use {
                it.moveToFirst()
                it.getInt(0)
            }
            database.close()
            assertEquals("version $version lost its rows on the way to $DATABASE_VERSION", 1, rows)
        }
    }

    /** A database exactly as the given version left it, holding one row to look for afterwards. */
    private fun createFromSchema(file: File, version: Int) {
        val schema = Json.parseToJsonElement(schemaFile(version).readText()).jsonObject.getValue("database").jsonObject
        assertEquals(version, schema.getValue("version").jsonPrimitive.int)
        file.parentFile?.mkdirs()
        SQLiteDatabase.openOrCreateDatabase(file, null).use { db ->
            schema.getValue("entities").jsonArray.map { it.jsonObject }.forEach { entity ->
                val table = entity.text("tableName")
                db.execSQL(entity.text("createSql").replace("\${TABLE_NAME}", table))
                (entity["indices"] as? JsonArray).orEmpty().forEach { index ->
                    db.execSQL(index.jsonObject.text("createSql").replace("\${TABLE_NAME}", table))
                }
            }
            schema.getValue("setupQueries").jsonArray.forEach { db.execSQL(it.jsonPrimitive.content) }
            db.execSQL("INSERT INTO sync_state (id, lastServerTime) VALUES (1, 12345)")
            db.version = version
        }
    }

    private fun JsonObject.text(key: String) = getValue(key).jsonPrimitive.content

    private fun schemaFile(version: Int): File {
        val path = "schemas/${AppDatabase::class.java.name}/$version.json"
        // Unit tests usually run from the module, but not under every runner.
        return listOf(File(path), File("app/$path")).firstOrNull(File::isFile) ?: File(path)
    }
}
