package com.pat.app.holidayplanner.data.local.dao

import androidx.room.Dao
import androidx.room.Query

/**
 * Which circle something is in, asked when a new row is made under it: a spot goes into its
 * city's circle, a stop into its route's, whatever circle happens to be selected at the time.
 * Null when there is no such row.
 */
@Dao
interface CircleDao {

    @Query("SELECT circleId FROM countries WHERE id = :id")
    suspend fun ofCountry(id: String): String?

    @Query("SELECT circleId FROM cities WHERE id = :id")
    suspend fun ofCity(id: String): String?

    @Query("SELECT circleId FROM spots WHERE id = :id")
    suspend fun ofSpot(id: String): String?

    @Query("SELECT circleId FROM routes WHERE id = :id")
    suspend fun ofRoute(id: String): String?

    @Query("SELECT circleId FROM trips WHERE id = :id")
    suspend fun ofTrip(id: String): String?
}
