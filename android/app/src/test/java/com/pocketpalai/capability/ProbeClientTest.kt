package com.pocketpal.capability

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.concurrent.thread

class ProbeClientTest {
  /** A stand-in for the `:capprobe` service; [behave] plays the probe process. */
  private class FakeTransport(
      private val binds: Boolean = true,
      private val behave: (ProbeEvents) -> Unit = {},
  ) : ProbeTransport {
    var started: String? = null
    var simulate: String? = null
    var killed = 0
    var closed = 0

    override fun start(target: String, simulate: String?, events: ProbeEvents): Boolean {
      started = target
      this.simulate = simulate
      if (binds) behave(events)
      return binds
    }

    override fun kill() {
      killed++
    }

    override fun close() {
      closed++
    }
  }

  private fun run(transport: ProbeTransport, target: String = "opencl", timeoutMs: Long = 2_000) =
      ProbeLines.parse(ProbeClient.run(transport, target, null, timeoutMs))

  @Test
  fun aReportIsPassedOnWithStatusOk() {
    val transport = FakeTransport { it.report("opencl.loaded=1\nopencl.build.plain=0") }
    val lines = run(transport)

    assertEquals("ok", lines["status"])
    assertEquals("opencl", lines["target"])
    assertEquals("1", lines["opencl.loaded"])
    assertEquals("0", lines["opencl.build.plain"])
    assertEquals("opencl", transport.started)
    assertEquals(0, transport.killed)
    assertEquals(1, transport.closed)
  }

  @Test
  fun aProbeProcessThatDiesIsProbeCrashed() {
    val transport = FakeTransport { it.died("disconnected") }
    val lines = run(transport)

    assertEquals(ProbeStatus.CRASHED, lines["status"])
    assertEquals("disconnected", lines["detail"])
    assertEquals(0, transport.killed)
    assertEquals(1, transport.closed)
  }

  @Test
  fun aCrashFromAnotherThreadAfterStartIsStillSeen() {
    val transport = FakeTransport { events ->
      thread {
        Thread.sleep(50)
        events.died("disconnected")
      }
    }
    assertEquals(ProbeStatus.CRASHED, run(transport)["status"])
  }

  @Test
  fun aProbeThatNeverAnswersTimesOutAndIsKilled() {
    val transport = FakeTransport { /* hangs: never reports */ }
    val started = System.nanoTime()
    val lines = run(transport, timeoutMs = 150)
    val waitedMs = (System.nanoTime() - started) / 1_000_000

    assertEquals(ProbeStatus.TIMEOUT, lines["status"])
    assertEquals(1, transport.killed)
    assertEquals(1, transport.closed)
    assertTrue("waited $waitedMs ms", waitedMs in 150..1_500)
  }

  @Test
  fun aDeathAfterTheReportDoesNotTurnItIntoACrash() {
    val transport = FakeTransport {
      it.report("htp.rpcLoaded=1")
      it.died("disconnected")
    }
    assertEquals("ok", run(transport, "hexagon")["status"])
  }

  @Test
  fun aServiceThatCannotBeBoundIsUnavailableNotCrashed() {
    val transport = FakeTransport(binds = false)
    val lines = run(transport)

    assertEquals(ProbeStatus.UNAVAILABLE, lines["status"])
    assertEquals("bind-failed", lines["detail"])
    assertEquals(0, transport.killed)
  }

  @Test
  fun aNullBindingIsUnavailable() {
    val transport = FakeTransport { it.unavailable("null-binding") }
    assertEquals(ProbeStatus.UNAVAILABLE, run(transport)["status"])
  }

  @Test
  fun aProbeThatCouldNotRunItsChecksIsUnavailable() {
    val transport = FakeTransport {
      it.report("device.chipset=SM8750\nprobe.error=no-probe-library")
    }
    val lines = run(transport)

    assertEquals(ProbeStatus.UNAVAILABLE, lines["status"])
    assertEquals("no-probe-library", lines["detail"])
  }

  @Test
  fun aStartThatThrowsIsUnavailable() {
    val transport = object : ProbeTransport {
      var closed = false
      override fun start(target: String, simulate: String?, events: ProbeEvents): Boolean =
          throw SecurityException("not allowed")
      override fun kill() = Unit
      override fun close() {
        closed = true
      }
    }
    val lines = run(transport)

    assertEquals(ProbeStatus.UNAVAILABLE, lines["status"])
    assertTrue(lines["detail"]!!.contains("SecurityException"))
    assertTrue(transport.closed)
  }

  @Test
  fun anUnknownTargetNeverStartsAProbe() {
    val transport = FakeTransport { it.report("x=1") }
    val lines = run(transport, "vulkan")

    assertEquals(ProbeStatus.UNAVAILABLE, lines["status"])
    assertNull(transport.started)
  }

  @Test
  fun theReportCannotOverrideTheEnvelope() {
    val transport = FakeTransport { it.report("status=probe-crashed\ntarget=hexagon\nk=v") }
    val lines = run(transport)

    assertEquals("ok", lines["status"])
    assertEquals("opencl", lines["target"])
    assertEquals("v", lines["k"])
  }

  @Test
  fun theSimulateFlagReachesTheTransport() {
    val transport = FakeTransport { it.died("disconnected") }
    ProbeClient.run(transport, "opencl", "crash", 1_000)
    assertEquals("crash", transport.simulate)
  }

  @Test
  fun aSessionKeepsTheFirstOutcome() {
    val session = ProbeSession()
    assertTrue(session.complete(ProbeOutcome.Crashed("first")))
    assertFalse(session.complete(ProbeOutcome.Report("late")))
    assertEquals(ProbeOutcome.Crashed("first"), session.await(10))
  }

  @Test
  fun linesParseSplitOnTheFirstEqualsAndSkipJunk() {
    val parsed = ProbeLines.parse("a=1\nnot a line\n=nokey\nb=x=y\n\nc = 3 ")
    assertEquals(mapOf("a" to "1", "b" to "x=y", "c" to "3"), parsed)
    assertEquals(emptyMap<String, String>(), ProbeLines.parse(null))
  }

  @Test
  fun formattedValuesNeverSpanLines() {
    val text = ProbeLines.format(mapOf("renderer" to "Adreno\n(TM) 830", "k" to "v"))
    assertEquals(mapOf("renderer" to "Adreno (TM) 830", "k" to "v"), ProbeLines.parse(text))
  }
}
