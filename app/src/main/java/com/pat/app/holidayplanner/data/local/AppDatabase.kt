package com.pat.app.holidayplanner.data.local

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverters
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase
import com.pat.app.holidayplanner.data.local.dao.CascadeDao
import com.pat.app.holidayplanner.data.local.dao.CountryDao
import com.pat.app.holidayplanner.data.local.dao.LinkDao
import com.pat.app.holidayplanner.data.local.dao.CityDao
import com.pat.app.holidayplanner.data.local.dao.RouteDao
import com.pat.app.holidayplanner.data.local.dao.RouteStopDao
import com.pat.app.holidayplanner.data.local.dao.SearchDao
import com.pat.app.holidayplanner.data.local.dao.SpotDao
import com.pat.app.holidayplanner.data.local.dao.SyncStateDao
import com.pat.app.holidayplanner.data.local.dao.TripDao
import com.pat.app.holidayplanner.data.local.dao.TripItemDao
import com.pat.app.holidayplanner.data.local.dao.UserDao
import com.pat.app.holidayplanner.data.local.dao.CircleDao

private const val DATABASE_NAME = "holiday_planner.db"

/**
 * The schema version. Raising it needs a way from every version since [FIRST_MIGRATED_VERSION]:
 * an `AutoMigration(from, to)` in the annotation below when Room can work it out from the exported
 * schemas in app/schemas (a column or table added), or a [Migration] in [MIGRATIONS] otherwise.
 * DatabaseMigrationTest opens every exported version and fails when one has no way forward, and
 * the schema file Room writes for the new version is committed with the change.
 */
internal const val DATABASE_VERSION = 18

/**
 * The first version that is migrated. Phones on anything older drop their database and pull it
 * all back from the backend, as every update did before.
 */
internal const val FIRST_MIGRATED_VERSION = 18

/** Hand-written steps, for changes Room cannot work out by itself (a rename, say). */
internal val MIGRATIONS: List<Migration> = emptyList()

/**
 * For a migration that adds something the backend already has, such as a new synced column: the
 * next sync pulls every row again and fills it in. Rows edited on the phone and not yet sent are
 * left as they are, since a newer local edit wins over the backend's copy.
 */
internal fun SupportSQLiteDatabase.pullEverythingAgain() {
    execSQL("UPDATE sync_state SET lastServerTime = 0")
}

@Database(
    entities = [
        UserEntity::class,
        CountryEntity::class,
        CityEntity::class,
        SpotEntity::class,
        LinkEntity::class,
        TripEntity::class,
        TripItemEntity::class,
        RouteEntity::class,
        RouteStopEntity::class,
        SyncStateEntity::class,
    ],
    version = DATABASE_VERSION,
    exportSchema = true,
)
@TypeConverters(Converters::class)
abstract class AppDatabase : RoomDatabase() {

    abstract fun userDao(): UserDao
    abstract fun countryDao(): CountryDao
    abstract fun cityDao(): CityDao
    abstract fun spotDao(): SpotDao
    abstract fun linkDao(): LinkDao
    abstract fun tripDao(): TripDao
    abstract fun tripItemDao(): TripItemDao
    abstract fun routeDao(): RouteDao
    abstract fun routeStopDao(): RouteStopDao
    abstract fun searchDao(): SearchDao
    abstract fun cascadeDao(): CascadeDao
    abstract fun circleDao(): CircleDao
    abstract fun syncStateDao(): SyncStateDao

    companion object {
        /**
         * An update keeps the database, edits not yet synced included. Only a phone coming from
         * before [FIRST_MIGRATED_VERSION] starts afresh and pulls everything back from the backend.
         */
        fun build(context: Context): AppDatabase =
            Room.databaseBuilder(context, AppDatabase::class.java, DATABASE_NAME)
                .withMigrations()
                .build()

        /** The migrations, and the old versions that are dropped instead; shared with the test. */
        internal fun RoomDatabase.Builder<AppDatabase>.withMigrations(): RoomDatabase.Builder<AppDatabase> {
            MIGRATIONS.forEach { addMigrations(it) }
            for (old in 1 until FIRST_MIGRATED_VERSION) fallbackToDestructiveMigrationFrom(true, old)
            // Only a developer goes back to an older build, and the backend has it all anyway.
            return fallbackToDestructiveMigrationOnDowngrade(true)
        }
    }
}
