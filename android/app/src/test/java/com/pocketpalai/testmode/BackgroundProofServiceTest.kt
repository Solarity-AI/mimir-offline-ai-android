package com.pocketpal.testmode

import android.content.ComponentName
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import com.pocketpal.BuildConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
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
    fun onlyTheIsolatedInferenceBenchmarkUsesSpecialUseOnAndroid14AndLater() {
        val sync = ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        val special = ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        val isolated = BuildConfig.FLAVOR == "e2e"
        assertEquals(if (isolated) sync or special else sync, serviceInfo().foregroundServiceType)
        val permissions = context.packageManager.getPackageInfo(
            context.packageName, PackageManager.GET_PERMISSIONS,
        ).requestedPermissions.orEmpty()
        assertEquals(isolated, "android.permission.FOREGROUND_SERVICE_SPECIAL_USE" in permissions)
        for (run in listOf("mimir-long-answer", "mimir-catalog-check")) {
            assertEquals(if (isolated) special else sync, proofForegroundType(run))
            assertEquals(sync, proofForegroundType(run, 33))
            assertEquals(0, proofForegroundType(run, 28))
        }
        assertEquals(sync, proofForegroundType("a downloaded model"))
        assertEquals(sync, proofForegroundType(null))
    }

    @Test
    fun aPlatformTimeoutStopsTheService() {
        val service = Robolectric.buildService(BackgroundProofService::class.java).create().get()
        service.onTimeout(1, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        assertTrue(shadowOf(service).isStoppedBySelf)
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
