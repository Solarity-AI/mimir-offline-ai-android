package com.pocketpal.testmode

import android.content.ComponentName
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BackgroundProofServiceTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun serviceInfo(): ServiceInfo = context.packageManager.getServiceInfo(
        ComponentName(context, BackgroundProofService::class.java),
        PackageManager.GET_META_DATA,
    )

    @Test
    fun onlyTheAdbShellMayStartTheService() {
        // DUMP is a signature|privileged|development permission: the shell
        // holds it, no installed app can, so the trigger stays adb-only.
        assertEquals("android.permission.DUMP", serviceInfo().permission)
    }

    @Test
    fun theServiceRunsAsADataSyncForegroundService() {
        assertTrue(serviceInfo().foregroundServiceType and ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC != 0)
    }

    @Test
    fun aRequestWithoutAModelIsRefused() {
        assertNull(BackgroundProofRequest.of(null, 3, null))
        assertNull(BackgroundProofRequest.of("   ", 3, null))
    }

    @Test
    fun runsDefaultTo3AndStayBetween0And10() {
        assertEquals(3, BackgroundProofRequest.of("LFM3", null, null)!!.runs)
        assertEquals(0, BackgroundProofRequest.of("LFM3", -2, null)!!.runs)
        assertEquals(10, BackgroundProofRequest.of("LFM3", 99, null)!!.runs)
        assertEquals("LFM3", BackgroundProofRequest.of(" LFM3 ", 2, " ")!!.model)
        assertNull(BackgroundProofRequest.of("LFM3", 2, " ")!!.prompt)
    }
}
