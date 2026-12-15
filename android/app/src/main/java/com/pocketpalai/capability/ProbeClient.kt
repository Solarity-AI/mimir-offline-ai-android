package com.pocketpal.capability

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/** Outcome values the JS side maps (src/services/capability/probe.ts). */
object ProbeStatus {
  /** The probe ran and answered; its lines say what works. */
  const val OK = "ok"
  /** The probe process died before answering: a driver crashed or exited. */
  const val CRASHED = "probe-crashed"
  /** The probe did not answer in time and was killed: a driver hung. */
  const val TIMEOUT = "probe-timeout"
  /** The probe could not run at all; says nothing about the drivers. */
  const val UNAVAILABLE = "probe-unavailable"
}

/** The backends the probe checks; `cpu` needs none. */
object ProbeTarget {
  const val OPENCL = "opencl"
  const val HEXAGON = "hexagon"
  val ALL = setOf(OPENCL, HEXAGON)
}

sealed class ProbeOutcome {
  data class Report(val lines: String) : ProbeOutcome()
  data class Crashed(val detail: String) : ProbeOutcome()
  object TimedOut : ProbeOutcome()
  data class Unavailable(val detail: String) : ProbeOutcome()
}

/** What the probe process reports back, from whichever thread sees it. */
interface ProbeEvents {
  fun report(lines: String)

  /** The probe process died (or its binding did) before a report. */
  fun died(detail: String)

  /** The probe could not be started; nothing ran. */
  fun unavailable(detail: String)
}

/** One probe run in the separate process; [ServiceProbeTransport] on Android. */
interface ProbeTransport {
  /** Start the probe for [target]; false when the service cannot be reached. */
  fun start(target: String, simulate: String?, events: ProbeEvents): Boolean

  /** End a probe that did not answer in time (kills the probe process). */
  fun kill()

  /** Release the connection. Called once, after the outcome is known. */
  fun close()
}

/** The first event wins; later ones (a death after the report) are ignored. */
class ProbeSession : ProbeEvents {
  private val outcome = AtomicReference<ProbeOutcome?>(null)
  private val done = CountDownLatch(1)

  fun complete(result: ProbeOutcome): Boolean {
    if (!outcome.compareAndSet(null, result)) return false
    done.countDown()
    return true
  }

  override fun report(lines: String) {
    complete(ProbeOutcome.Report(lines))
  }

  override fun died(detail: String) {
    complete(ProbeOutcome.Crashed(detail))
  }

  override fun unavailable(detail: String) {
    complete(ProbeOutcome.Unavailable(detail))
  }

  /** The outcome, or [ProbeOutcome.TimedOut] after [timeoutMs]. */
  fun await(timeoutMs: Long): ProbeOutcome {
    if (!done.await(timeoutMs, TimeUnit.MILLISECONDS)) {
      complete(ProbeOutcome.TimedOut)
    }
    return outcome.get() ?: ProbeOutcome.TimedOut
  }
}

/**
 * Runs one probe and turns every way it can end into `key=value` lines with a
 * `status`. Never throws: a crash or hang of the probe is an answer
 * ([ProbeStatus.CRASHED], [ProbeStatus.TIMEOUT]), and the app process only
 * ever waits, so a broken driver costs at most [timeoutMs].
 */
object ProbeClient {
  /** Set by the probe process when it could not run its checks. */
  const val PROBE_ERROR_KEY = "probe.error"

  fun run(
      transport: ProbeTransport,
      target: String,
      simulate: String?,
      timeoutMs: Long,
      clock: () -> Long = System::currentTimeMillis,
  ): String {
    val startedAt = clock()
    if (target !in ProbeTarget.ALL) {
      return envelope(target, ProbeOutcome.Unavailable("unknown-target"), 0)
    }
    val session = ProbeSession()
    val outcome = try {
      if (transport.start(target, simulate, session)) {
        session.await(timeoutMs)
      } else {
        ProbeOutcome.Unavailable("bind-failed")
      }
    } catch (e: Exception) {
      ProbeOutcome.Unavailable("start-failed: ${e.javaClass.simpleName}")
    }
    if (outcome is ProbeOutcome.TimedOut) {
      try {
        transport.kill()
      } catch (_: Exception) {
        // The probe is abandoned either way; the app keeps going.
      }
    }
    try {
      transport.close()
    } catch (_: Exception) {
      // Already unbound or the process is gone.
    }
    return envelope(target, outcome, clock() - startedAt)
  }

  fun envelope(target: String, outcome: ProbeOutcome, elapsedMs: Long): String {
    val head = linkedMapOf("target" to target, "elapsedMs" to elapsedMs.toString())
    when (outcome) {
      is ProbeOutcome.Report -> {
        val report = ProbeLines.parse(outcome.lines)
        val error = report[PROBE_ERROR_KEY]
        head["status"] = if (error == null) ProbeStatus.OK else ProbeStatus.UNAVAILABLE
        if (error != null) head["detail"] = error
        return ProbeLines.format(head + report.filterKeys { it !in head })
      }
      is ProbeOutcome.Crashed -> {
        head["status"] = ProbeStatus.CRASHED
        head["detail"] = outcome.detail
      }
      is ProbeOutcome.TimedOut -> head["status"] = ProbeStatus.TIMEOUT
      is ProbeOutcome.Unavailable -> {
        head["status"] = ProbeStatus.UNAVAILABLE
        head["detail"] = outcome.detail
      }
    }
    return ProbeLines.format(head)
  }
}
