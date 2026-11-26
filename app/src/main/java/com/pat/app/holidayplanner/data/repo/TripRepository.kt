package com.pat.app.holidayplanner.data.repo

import com.pat.app.holidayplanner.data.local.RouteStopHours
import com.pat.app.holidayplanner.data.local.SyncMeta
import com.pat.app.holidayplanner.data.local.TripEntity
import com.pat.app.holidayplanner.data.local.TripItemEntity
import com.pat.app.holidayplanner.data.local.TripItemRow
import com.pat.app.holidayplanner.data.local.TripRow
import com.pat.app.holidayplanner.data.local.dao.CascadeDao
import com.pat.app.holidayplanner.data.local.dao.TripDao
import com.pat.app.holidayplanner.data.local.dao.TripItemDao
import com.pat.app.holidayplanner.data.sync.Transactor
import com.pat.app.holidayplanner.domain.LocalTimes
import com.pat.app.holidayplanner.domain.TripItemType
import com.pat.app.holidayplanner.domain.newId
import kotlinx.coroutines.flow.Flow

class TripRepository(
    private val dao: TripDao,
    private val itemDao: TripItemDao,
    private val cascadeDao: CascadeDao,
    private val transactor: Transactor,
    private val writer: LocalWriter,
) {

    fun observeTrips(): Flow<List<TripEntity>> = dao.observeAll()

    fun observeTripRows(): Flow<List<TripRow>> = dao.observeRows()

    fun observeTrip(id: String): Flow<TripEntity?> = dao.observeById(id)

    fun observeItems(tripId: String): Flow<List<TripItemEntity>> = itemDao.observeByTrip(tripId)

    /** The items with what they point at resolved, which is what the day view shows. */
    fun observeItemRows(tripId: String): Flow<List<TripItemRow>> = itemDao.observeRowsByTrip(tripId)

    fun observeStopHours(tripId: String): Flow<List<RouteStopHours>> = itemDao.observeStopHours(tripId)

    suspend fun add(name: String, countryId: String, startDate: String, endDate: String): String {
        val stamp = writer.stampUnder { ofCountry(countryId) }
        val id = newId()
        val trip = TripEntity(
            meta = SyncMeta.created(id, stamp.now, stamp.userId, stamp.circleId),
            name = name.trim(),
            countryId = countryId,
            startDate = startDate,
            endDate = endDate,
            notes = "",
        )
        dao.upsert(listOf(trip))
        writer.requestSync()
        return id
    }

    suspend fun update(trip: TripEntity) {
        val stamp = writer.stamp()
        dao.upsert(listOf(trip.copy(meta = trip.meta.touched(stamp.now, stamp.userId))))
        writer.requestSync()
    }

    suspend fun findItem(id: String): TripItemEntity? = itemDao.find(id)

    fun observeItem(id: String): Flow<TripItemEntity?> = itemDao.observeById(id)

    /** The ISO code of the country a trip is to, or empty when it has none yet. */
    suspend fun countryIsoOf(tripId: String): String = dao.countryIso(tripId).orEmpty()

    /**
     * A new item on a day of a trip. A spot or route item points at the thing it is; a flight
     * starts empty and is filled in on its own screen.
     */
    suspend fun addItem(
        tripId: String,
        type: TripItemType,
        title: String = "",
        spotId: String = "",
        routeId: String = "",
        startLocal: String = "",
    ): String {
        val stamp = writer.stampUnder { ofTrip(tripId) }
        val id = newId()
        val item = TripItemEntity(
            meta = SyncMeta.created(id, stamp.now, stamp.userId, stamp.circleId),
            tripId = tripId,
            type = type,
            title = title.trim(),
            origin = "",
            destination = "",
            startLocal = startLocal,
            startTimeZone = "",
            endLocal = "",
            endTimeZone = "",
            spotId = spotId,
            routeId = routeId,
            bookingRef = "",
            notes = "",
        )
        itemDao.upsert(listOf(item))
        writer.requestSync()
        return id
    }

    /**
     * Saves [previous] and puts the leg that follows it on the trip, filled in from it; answers
     * the new leg's id. This is how a journey with a change is made, one leg at a time.
     */
    suspend fun addFollowingLeg(previous: TripItemEntity): String {
        updateItem(previous)
        val id = addItem(previous.tripId, previous.type)
        val fresh = itemDao.find(id) ?: return id
        itemDao.upsert(listOf(followingLeg(previous, fresh)))
        writer.requestSync()
        return id
    }

    suspend fun updateItem(item: TripItemEntity) {
        val stamp = writer.stamp()
        itemDao.upsert(listOf(item.copy(meta = item.meta.touched(stamp.now, stamp.userId))))
        writer.requestSync()
    }

    suspend fun deleteItem(id: String) {
        val current = itemDao.find(id) ?: return
        val stamp = writer.stamp()
        itemDao.upsert(listOf(current.copy(meta = current.meta.touched(stamp.now, stamp.userId, deleted = true))))
        writer.requestSync()
    }

    /**
     * The zone a new item should start with: whatever the trip already uses, else the device's.
     * Most trips happen in one place, so repeating the last answer is nearly always right.
     */
    suspend fun suggestedTimeZone(tripId: String): String = itemDao.lastTimeZone(tripId).orEmpty()

    suspend fun deleteImpact(id: String): DeleteImpact = DeleteImpact(items = dao.countItems(id))

    suspend fun delete(id: String) {
        val stamp = writer.stamp()
        transactor.transaction {
            cascadeDao.deleteItemsOfTrip(id, stamp.now, stamp.userId)
            cascadeDao.deleteTrip(id, stamp.now, stamp.userId)
        }
        writer.requestSync()
    }
}

/**
 * The leg after [previous], as far as it can be known: it leaves where [previous] arrives, on that
 * day and that clock, as the same kind and under the same booking. The time is left to be filled.
 */
internal fun followingLeg(previous: TripItemEntity, base: TripItemEntity): TripItemEntity {
    val day = LocalTimes.dateOf(previous.endLocal) ?: LocalTimes.dateOf(previous.startLocal)
    val zone = previous.endTimeZone.ifBlank { previous.startTimeZone }
    return base.copy(
        type = previous.type,
        origin = previous.destination,
        startLocal = day?.let(LocalTimes::writeDate).orEmpty(),
        startTimeZone = zone,
        endTimeZone = zone,
        bookingRef = previous.bookingRef,
    )
}
