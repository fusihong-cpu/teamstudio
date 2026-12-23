# Third-Party Notices

This repository includes or references the following third-party components. Their respective licenses and notices are preserved below and remain binding for redistribution.

## 1. QuickJS & quickjs-emscripten
- **Location**: `app/server/vendor/quick-check.cjs`
- **License**: MIT License
- **Full License Text**: [`app/server/vendor/LICENSE-quickjs.txt`](app/server/vendor/LICENSE-quickjs.txt)
- **Upstream**:
  - QuickJS: https://bellard.org/quickjs/ (Copyright (c) 2017-2021 Fabrice Bellard, Charlie Gordon)
  - quickjs-emscripten: https://github.com/justjake/quickjs-emscripten (Copyright (c) 2019-2024 Jake Teton-Landis)

## 2. Microsoft Edge WebView2 SDK (Optional Windows Native Build)
- **Usage**: Referenced only when compiling the optional Windows native host (`desktop/Studio.cs`) via `build-desktop.py`. No Microsoft binary DLLs are committed to this source repository.
- **License**: Microsoft WebView2 SDK License (BSD-style redistribution terms by Microsoft Corporation; requires retaining Microsoft copyright notice, disclaimer, and `NOTICE.txt` if you redistribute compiled binaries together with WebView2Loader/SDK DLLs).
- **Upstream**: https://developer.microsoft.com/microsoft-edge/webview2/

## 3. External Runtimes & Tools (Not Bundled)
TeamStudio integrates optionally with user-installed tools such as Node.js, Python, Ollama, LM Studio, Git, FFmpeg, and vendor AI CLIs. None of these third-party binaries or model weights are bundled in this repository; users obtain and govern them under their own respective licenses.
