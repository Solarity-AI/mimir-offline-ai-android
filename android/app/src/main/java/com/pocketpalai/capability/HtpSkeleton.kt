package com.pocketpal.capability

/**
 * Hexagon (HTP) skeleton check: which DSP architecture this phone has and
 * whether the matching skeleton llama.rn packages is present and really built
 * for it. Detect only: the skeleton is read as bytes and its ELF header
 * checked; it is never loaded onto the DSP, and no model is loaded.
 */
object HtpSkeleton {
  /** ELF `e_machine` of Qualcomm Hexagon (QDSP6). */
  const val EM_QDSP6 = 164

  /** Skeletons llama.rn copies to `assets/ggml-hexagon` (see its build.gradle). */
  val PACKAGED_ARCHS = listOf(73, 75, 79, 81, 85)

  /** Fallback when the DSP cannot be asked: Snapdragon SoC to Hexagon arch. */
  private val SOC_ARCH = mapOf(
      "SM8550" to 73, // Snapdragon 8 Gen 2
      "SM8650" to 75, // Snapdragon 8 Gen 3
      "SM8750" to 79, // Snapdragon 8 Elite
      "SM8850" to 81, // Snapdragon 8 Elite Gen 5
  )

  private const val ELF_HEADER_SIZE = 0x34

  fun assetPath(arch: Int) = "ggml-hexagon/libggml-htp-v$arch.so"

  /**
   * The arch in the low byte of FastRPC's ARCH_VER (and of a skeleton's
   * `e_flags`), written in hex digits: 0x79 is v79. Same decoding as
   * ggml-hexagon's `htpdrv_get_arch`. Null for 0 or a non-decimal digit.
   */
  fun decodeArch(raw: Long): Int? {
    val value = (raw and 0xff).toInt()
    val high = value shr 4
    val low = value and 0x0f
    if (value == 0 || high > 9 || low > 9) return null
    return high * 10 + low
  }

  fun archForSoc(soc: String?): Int? {
    val model = soc?.trim()?.uppercase() ?: return null
    return SOC_ARCH.entries.firstOrNull { model.startsWith(it.key) }?.value
  }

  /** Hexagon arch of a 32-bit little-endian QDSP6 ELF header, else null. */
  fun headerArch(header: ByteArray?): Int? {
    if (header == null || header.size < ELF_HEADER_SIZE) return null
    val magic = header[0] == 0x7f.toByte() &&
        header[1] == 'E'.code.toByte() &&
        header[2] == 'L'.code.toByte() &&
        header[3] == 'F'.code.toByte()
    val elf32 = header[4] == 1.toByte()
    val littleEndian = header[5] == 1.toByte()
    if (!magic || !elf32 || !littleEndian) return null
    if (u16(header, 0x12) != EM_QDSP6) return null
    return decodeArch(u32(header, 0x24))
  }

  /**
   * `htp.*` facts for the probe report. [native] is the native probe's output
   * (`htp.archVer`, `htp.archVerErr`); [readHeader] returns the first bytes of
   * a packaged asset, or null when it is missing.
   */
  fun check(
      native: Map<String, String>,
      soc: String?,
      readHeader: (assetPath: String) -> ByteArray?,
  ): Map<String, String> {
    val facts = linkedMapOf<String, String>()
    val dspArch = if (native["htp.archVerErr"] == "0") {
      native["htp.archVer"]?.toLongOrNull()?.let(::decodeArch)
    } else {
      null
    }
    val arch = dspArch ?: archForSoc(soc)
    facts["htp.archSource"] = when {
      dspArch != null -> "dsp"
      arch != null -> "soc"
      else -> "none"
    }
    if (arch == null) return facts
    facts["htp.arch"] = arch.toString()
    if (arch !in PACKAGED_ARCHS) {
      facts["htp.skeleton"] = "none"
      return facts
    }
    val path = assetPath(arch)
    facts["htp.skeleton"] = path.substringAfterLast('/')
    val header = try {
      readHeader(path)
    } catch (_: Exception) {
      null
    }
    val built = headerArch(header)
    facts["htp.skeletonOk"] = if (built == arch) "1" else "0"
    if (header == null) {
      facts["htp.skeletonError"] = "missing"
    } else if (built != arch) {
      facts["htp.skeletonError"] = "header-mismatch"
    }
    return facts
  }

  /** How many header bytes [check] needs. */
  const val HEADER_BYTES = ELF_HEADER_SIZE

  private fun u16(bytes: ByteArray, at: Int) =
      (bytes[at].toInt() and 0xff) or ((bytes[at + 1].toInt() and 0xff) shl 8)

  private fun u32(bytes: ByteArray, at: Int): Long =
      (u16(bytes, at).toLong()) or (u16(bytes, at + 2).toLong() shl 16)
}
