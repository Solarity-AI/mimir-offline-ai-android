# Notice

This repository is a fork of [PocketPal AI](https://github.com/a-ghorbani/pocketpal-ai).

Original work: Copyright (c) 2024 Asghar Ghorbani, under the MIT License (see [LICENSE](LICENSE), kept unchanged).

Fork base: upstream tag `v1.25.1`, commit `f83a9095fc24439153e404aecff66a3828b1d0d2`, kept here as tag `upstream-v1.25.1`.

Upstream commits picked after the tag, shipped together in this fork's first pull request:

| Upstream PR | Upstream commit | Change |
|---|---|---|
| [1130](https://github.com/a-ghorbani/pocketpal-ai/pull/1130) | `703a885f` | Model downloads stop after 10 s on Xiaomi phones on battery |
| [1121](https://github.com/a-ghorbani/pocketpal-ai/pull/1121) | `d6058acc` | Local API server: Allow web apps switch with CORS |
| [1100](https://github.com/a-ghorbani/pocketpal-ai/pull/1100) | `93dd3def` | Memory estimate per model architecture |
| [1133](https://github.com/a-ghorbani/pocketpal-ai/pull/1133) | `d1b05cd3` | Build secrets kept out of app config |
| [1144](https://github.com/a-ghorbani/pocketpal-ai/pull/1144) | `fbd07530` | One memory check for the model surfaces |

## Where the fork differs from the picked commits

| Upstream change | Fork behavior | Why |
|---|---|---|
| 1130 treats every job stop the app did not request, `STOP_REASON_USER` included, as a stop by the phone and requeues the download | A `STOP_REASON_USER` stop (the user stops the app's job from Android settings or Task Manager) fails the download as "stopped by the user" and keeps the part file, so Retry resumes it | A stop the user asked for must stay stopped. Xiaomi Android 14+ phones, where the 10 s battery kill was seen, use 1130's foreground service and never reach this path |

Other changes made in this fork are listed in its pull requests.

## Third-party parts added by the fork

| Part | Version | License | Used for |
|---|---|---|---|
| [PdfBox-Android](https://github.com/TomRoush/PdfBox-Android), a port of [Apache PDFBox](https://pdfbox.apache.org) | 2.0.27.0 | [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) | Text of PDF files; used unchanged, without its BouncyCastle dependency |
| [Tesseract4Android](https://github.com/adaptech-cz/Tesseract4Android) with [Tesseract](https://github.com/tesseract-ocr/tesseract) 5.5.1, [Leptonica](http://www.leptonica.org) 1.85.0, libjpeg v9f and libpng 1.6.48 | 4.9.0 | [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0); Leptonica: [BSD 2-Clause](http://www.leptonica.org/about-the-license.html); [libjpeg](https://ijg.org) and [libpng](http://www.libpng.org/pub/png/src/libpng-LICENSE.txt): their own licenses | Text of scanned PDF pages; used unchanged |
| [Tesseract language files](https://github.com/tesseract-ocr/tessdata_fast) for English and Turkish | `87416418` | [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) | Text of scanned PDF pages; the build adds them unchanged |

This software is based in part on the work of the Independent JPEG Group.

The notice that comes with PdfBox-Android:

> Apache PDFBox. Copyright 2014 The Apache Software Foundation.
> This product includes software developed at The Apache Software Foundation (<http://www.apache.org/>).
>
> Based on source code originally developed in the PDFBox and FontBox projects. Copyright (c) 2002-2007, www.pdfbox.org
>
> Based on source code originally developed in the PaDaF project. Copyright (c) 2010 Atos Worldline SAS
>
> Includes the Adobe Glyph List. Copyright 1997, 1998, 2002, 2007, 2010 Adobe Systems Incorporated.
>
> Includes the Zapf Dingbats Glyph List. Copyright 2002, 2010 Adobe Systems Incorporated.
>
> Includes the Script Property (Scripts-10.0.0.txt). Copyright 2017 Unicode, Inc.
