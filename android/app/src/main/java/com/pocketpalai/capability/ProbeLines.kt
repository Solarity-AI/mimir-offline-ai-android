package com.pocketpal.capability

/**
 * The capability probe's wire format: one `key=value` per line. The native
 * probe writes it, the service passes it on, and the JS side parses the same
 * text (src/services/capability/probe.ts). Plain text keeps this logic on the
 * plain JVM, without org.json.
 */
object ProbeLines {
  /** Lines without `=` are skipped; a later key replaces an earlier one. */
  fun parse(text: String?): Map<String, String> {
    if (text.isNullOrEmpty()) return emptyMap()
    val values = linkedMapOf<String, String>()
    for (line in text.lineSequence()) {
      val split = line.indexOf('=')
      if (split <= 0) continue
      values[line.substring(0, split).trim()] = line.substring(split + 1).trim()
    }
    return values
  }

  fun format(values: Map<String, String>): String =
      values.entries.joinToString("\n") { (key, value) ->
        "${clean(key)}=${clean(value)}"
      }

  private fun clean(text: String) = text.replace('\n', ' ').replace('\r', ' ')
}
