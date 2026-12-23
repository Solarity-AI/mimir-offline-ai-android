package com.pocketpal.download

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.execSQL

@Database(
    entities = [DownloadEntity::class],
    version = 5,
    exportSchema = false
)
abstract class DownloadDatabase : RoomDatabase() {
    abstract fun downloadDao(): DownloadDao

    companion object {
        private const val DATABASE_NAME = "downloads.db"

        private val MIGRATION_1_2 = object : Migration(1, 2) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL("ALTER TABLE downloads ADD COLUMN authToken TEXT")
            }
        }

        private val MIGRATION_2_3_SQL = listOf(
            "ALTER TABLE downloads ADD COLUMN etag TEXT",
            "ALTER TABLE downloads ADD COLUMN stalledRuns INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE downloads ADD COLUMN failureUnreported INTEGER NOT NULL DEFAULT 0",
        )

        val MIGRATION_2_3 = object : Migration(2, 3) {
            override fun migrate(database: SupportSQLiteDatabase) {
                MIGRATION_2_3_SQL.forEach(database::execSQL)
            }

            override fun migrate(connection: SQLiteConnection) {
                MIGRATION_2_3_SQL.forEach(connection::execSQL)
            }
        }

        private const val MIGRATION_3_4_SQL = "ALTER TABLE downloads ADD COLUMN expectedSha256 TEXT"

        val MIGRATION_3_4 = object : Migration(3, 4) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL(MIGRATION_3_4_SQL)
            }

            override fun migrate(connection: SQLiteConnection) {
                connection.execSQL(MIGRATION_3_4_SQL)
            }
        }

        private const val MIGRATION_4_5_SQL = "ALTER TABLE downloads ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0"

        val MIGRATION_4_5 = object : Migration(4, 5) {
            override fun migrate(database: SupportSQLiteDatabase) {
                database.execSQL(MIGRATION_4_5_SQL)
            }

            override fun migrate(connection: SQLiteConnection) {
                connection.execSQL(MIGRATION_4_5_SQL)
            }
        }

        @Volatile
        private var INSTANCE: DownloadDatabase? = null

        fun getInstance(context: Context): DownloadDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    DownloadDatabase::class.java,
                    DATABASE_NAME
                )
                .addMigrations(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5)
                .build()
                .also { INSTANCE = it }
            }
        }
    }
} 