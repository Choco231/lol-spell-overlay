const { spawn } = require("node:child_process");

function buildCaptureWorkerScript() {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$ocrEngine = $null
$ocrAwaitGeneric = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Foundation, ContentType=WindowsRuntime]
  $null = [Windows.Storage.Streams.DataWriter, Windows.Foundation, ContentType=WindowsRuntime]
  $ocrAwaitGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq ('IAsyncOperation' + [char]96 + '1')
  })[0]
  $koLang = [Windows.Globalization.Language]::new("ko")
  $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($koLang)
  if ($null -eq $ocrEngine) {
    $ocrEngine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  }
} catch {
  $ocrEngine = $null
}

function Invoke-WinRtAsync($op, $resultType) {
  $task = $ocrAwaitGeneric.MakeGenericMethod($resultType).Invoke($null, @($op))
  $task.Wait()
  return $task.Result
}

function Invoke-LocalOcrBase64([string]$b64) {
  if ($null -eq $ocrEngine -or $null -eq $ocrAwaitGeneric) {
    return "OCR_UNAVAILABLE"
  }
  $rawBytes = [Convert]::FromBase64String($b64)
  $inMs = New-Object System.IO.MemoryStream (,$rawBytes)
  $orig = [System.Drawing.Bitmap]::FromStream($inMs)
  try {
    $scale = if ($orig.Width -le 800) { 2 } else { 1 }
    $upW = [int]($orig.Width * $scale)
    $upH = [int]($orig.Height * $scale)
    $up = New-Object System.Drawing.Bitmap $upW, $upH
    try {
      $g = [System.Drawing.Graphics]::FromImage($up)
      try {
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.DrawImage($orig, 0, 0, $upW, $upH)
      } finally { $g.Dispose() }
      $pngMs = New-Object System.IO.MemoryStream
      try {
        $up.Save($pngMs, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBytes = $pngMs.ToArray()
      } finally { $pngMs.Dispose() }
    } finally { $up.Dispose() }
  } finally {
    $orig.Dispose()
    $inMs.Dispose()
  }

  $ras = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  try {
    $writer = New-Object Windows.Storage.Streams.DataWriter ($ras.GetOutputStreamAt(0))
    $writer.WriteBytes($pngBytes)
    $null = Invoke-WinRtAsync ($writer.StoreAsync()) ([uint32])
    $writer.DetachStream() | Out-Null
    $ras.Seek(0)
    $decoder = Invoke-WinRtAsync ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $softBmp = Invoke-WinRtAsync ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrRes = Invoke-WinRtAsync ($ocrEngine.RecognizeAsync($softBmp)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($ln in $ocrRes.Lines) {
      $lines += $ln.Text
    }
    $json = ConvertTo-Json -InputObject $lines -Compress
    $outB64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
    return "OCR_OK " + $outB64
  } finally {
    $ras.Dispose()
  }
}
Add-Type -TypeDefinition @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;

public static class RoiScreenCapturer {
  [DllImport("user32.dll")]
  private static extern bool SetProcessDPIAware();

  [DllImport("user32.dll")]
  private static extern int GetSystemMetrics(int nIndex);

  private const int SM_CXSCREEN = 0;
  private const int SM_CYSCREEN = 1;
  private static byte[] _prevThumb = null;
  private static readonly ImageCodecInfo JpegCodec = ImageCodecInfo
    .GetImageDecoders()
    .First(c => c.FormatID == ImageFormat.Jpeg.Guid);

  public static void Init() {
    try { SetProcessDPIAware(); } catch {}
  }

  public static void ResetDiff() {
    _prevThumb = null;
  }

  public static string CaptureRoi(double xPct, double yPct, double wPct, double hPct, bool force, double diffThreshold, int maxWidth) {
    int screenW = Math.Max(1, GetSystemMetrics(SM_CXSCREEN));
    int screenH = Math.Max(1, GetSystemMetrics(SM_CYSCREEN));

    int x = Math.Max(0, Math.Min(screenW - 1, (int)Math.Round(screenW * (xPct / 100.0))));
    int y = Math.Max(0, Math.Min(screenH - 1, (int)Math.Round(screenH * (yPct / 100.0))));
    int w = Math.Max(24, Math.Min(screenW - x, (int)Math.Round(screenW * (wPct / 100.0))));
    int h = Math.Max(24, Math.Min(screenH - y, (int)Math.Round(screenH * (hPct / 100.0))));

    using (var bmp = new Bitmap(w, h, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.CopyFromScreen(x, y, 0, 0, new Size(w, h), CopyPixelOperation.SourceCopy);
      }

      // Fast 24x24 grayscale thumbnail diff (~0.3ms)
      const int TW = 24;
      const int TH = 24;
      byte[] thumb = new byte[TW * TH];
      using (var small = new Bitmap(TW, TH, PixelFormat.Format24bppRgb)) {
        using (var sg = Graphics.FromImage(small)) {
          sg.InterpolationMode = InterpolationMode.Low;
          sg.DrawImage(bmp, 0, 0, TW, TH);
        }
        int idx = 0;
        for (int ty = 0; ty < TH; ty++) {
          for (int tx = 0; tx < TW; tx++) {
            Color c = small.GetPixel(tx, ty);
            thumb[idx++] = (byte)((c.R * 30 + c.G * 59 + c.B * 11) / 100);
          }
        }
      }

      double diffScore = 255.0;
      if (_prevThumb != null && _prevThumb.Length == thumb.Length) {
        long sum = 0;
        for (int i = 0; i < thumb.Length; i++) {
          sum += Math.Abs(thumb[i] - _prevThumb[i]);
        }
        diffScore = (double)sum / thumb.Length;
      }

      if (!force && diffScore < diffThreshold) {
        return "UNCHANGED " + diffScore.ToString("F2", System.Globalization.CultureInfo.InvariantCulture);
      }

      if (!force) {
        _prevThumb = thumb;
      }

      // Downscale to maxWidth (default 640px for fast Vision AI, or up to 1920px for crisp ROI picker freeze)
      int capW = maxWidth > 0 ? maxWidth : 640;
      int outW = w;
      int outH = h;
      if (outW > capW) {
        outH = Math.Max(32, (int)Math.Round(h * ((double)capW / outW)));
        outW = capW;
      }

      using (var resized = (outW == w && outH == h) ? null : new Bitmap(outW, outH, PixelFormat.Format24bppRgb)) {
        Bitmap target = bmp;
        if (resized != null) {
          using (var rg = Graphics.FromImage(resized)) {
            rg.InterpolationMode = InterpolationMode.Bilinear;
            rg.DrawImage(bmp, 0, 0, outW, outH);
          }
          target = resized;
        }

        using (var ms = new MemoryStream()) {
          using (var ep = new EncoderParameters(1)) {
            ep.Param[0] = new EncoderParameter(Encoder.Quality, 88L);
            target.Save(ms, JpegCodec, ep);
          }
          string b64 = Convert.ToBase64String(ms.ToArray());
          return "FRAME " + diffScore.ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + " " + outW + " " + outH + " " + b64;
        }
      }
    }
  }
}
"@ -ReferencedAssemblies System.Drawing

[RoiScreenCapturer]::Init()
$ocrFlag = if ($null -ne $ocrEngine) { "1" } else { "0" }
[Console]::Out.WriteLine("READY " + $ocrFlag)
[Console]::Out.Flush()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $trimmed = $line.Trim()
  if ($trimmed -eq "QUIT") { break }
  if ($trimmed -eq "RESET") {
    [RoiScreenCapturer]::ResetDiff()
    [Console]::Out.WriteLine("RESET_OK")
    [Console]::Out.Flush()
    continue
  }
  if ($trimmed.StartsWith("OCR_B64 ")) {
    try {
      $b64Input = $trimmed.Substring(8).Trim()
      $ocrOut = Invoke-LocalOcrBase64 $b64Input
      [Console]::Out.WriteLine($ocrOut)
      [Console]::Out.Flush()
    } catch {
      [Console]::Out.WriteLine("OCR_ERR " + ($_.Exception.Message -replace "[\\r\\n]+"," "))
      [Console]::Out.Flush()
    }
    continue
  }
  if ($trimmed.StartsWith("CAPTURE ")) {
    try {
      $parts = $trimmed.Split(' ')
      $inv = [System.Globalization.CultureInfo]::InvariantCulture
      $xPct = [double]::Parse($parts[1], $inv)
      $yPct = [double]::Parse($parts[2], $inv)
      $wPct = [double]::Parse($parts[3], $inv)
      $hPct = [double]::Parse($parts[4], $inv)
      $force = ($parts[5] -eq "1")
      $thresh = [double]::Parse($parts[6], $inv)
      $maxW = if ($parts.Length -ge 8) { [int]$parts[7] } else { 640 }
      $res = [RoiScreenCapturer]::CaptureRoi($xPct, $yPct, $wPct, $hPct, $force, $thresh, $maxW)
      [Console]::Out.WriteLine($res)
      [Console]::Out.Flush()
    } catch {
      [Console]::Out.WriteLine("ERR " + ($_.Exception.Message -replace "[\\r\\n]+"," "))
      [Console]::Out.Flush()
    }
  }
}
`;
}

function createScreenCaptureWorker({ logger = () => {} } = {}) {
  let child = null;
  let readyPromise = null;
  let ocrAvailable = false;
  let pendingQueue = [];

  function flushPendingWithError(err) {
    const queue = pendingQueue;
    pendingQueue = [];
    for (const item of queue) {
      clearTimeout(item.timer);
      item.reject(err);
    }
  }

  function ensureStarted() {
    if (child && readyPromise) return readyPromise;
    if (process.platform !== "win32") {
      return Promise.reject(new Error("Windows only"));
    }

    const script = buildCaptureWorkerScript();
    const encoded = Buffer.from(script, "utf16le").toString("base64");

    readyPromise = new Promise((resolveReady, rejectReady) => {
      let isReady = false;
      const proc = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true
        }
      );
      child = proc;

      const readyTimer = setTimeout(() => {
        if (!isReady) {
          stop();
          rejectReady(new Error("screen capture worker startup timeout"));
        }
      }, 8000);

      let buffer = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", chunk => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (!isReady && (trimmed === "READY" || trimmed.startsWith("READY "))) {
            isReady = true;
            ocrAvailable = trimmed.endsWith(" 1");
            clearTimeout(readyTimer);
            logger(`screen-capture ROI worker ready (localOCR=${ocrAvailable ? "on" : "off"})`);
            resolveReady();
            continue;
          }
          const next = pendingQueue.shift();
          if (next) {
            clearTimeout(next.timer);
            next.resolve(trimmed);
          }
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", errChunk => {
        const msg = errChunk.trim();
        if (msg && !msg.startsWith("#< CLIXML")) logger(`screen-capture stderr: ${msg}`);
      });

      proc.on("exit", code => {
        clearTimeout(readyTimer);
        if (child === proc) {
          child = null;
          readyPromise = null;
        }
        const exitErr = new Error(`screen-capture worker exited (${code})`);
        if (!isReady) rejectReady(exitErr);
        flushPendingWithError(exitErr);
      });
    });

    return readyPromise;
  }

  async function sendCommand(commandLine, timeoutMs = 4000) {
    await ensureStarted();
    if (!child || !child.stdin.writable) {
      throw new Error("screen-capture worker not writable");
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = pendingQueue.findIndex(item => item.resolve === resolve);
        if (idx >= 0) pendingQueue.splice(idx, 1);
        reject(new Error("screen-capture command timeout"));
      }, timeoutMs);

      pendingQueue.push({ resolve, reject, timer });
      child.stdin.write(`${commandLine}\n`);
    });
  }

  async function captureRoi(roi, { force = false, diffThreshold = 2.2, maxWidth = 640 } = {}) {
    const xPct = Number(roi?.xPct ?? 0).toFixed(1);
    const yPct = Number(roi?.yPct ?? 54).toFixed(1);
    const wPct = Number(roi?.wPct ?? 36).toFixed(1);
    const hPct = Number(roi?.hPct ?? 36).toFixed(1);
    const maxW = Math.max(128, Math.min(3840, Math.round(Number(maxWidth) || 640)));
    const capturedAt = Date.now();
    const raw = await sendCommand(
      `CAPTURE ${xPct} ${yPct} ${wPct} ${hPct} ${force ? 1 : 0} ${Number(diffThreshold).toFixed(2)} ${maxW}`
    );

    if (raw.startsWith("UNCHANGED ")) {
      return {
        changed: false,
        diffScore: Number(raw.slice("UNCHANGED ".length)) || 0,
        capturedAt
      };
    }

    if (raw.startsWith("FRAME ")) {
      const parts = raw.split(" ");
      const diffScore = Number(parts[1]) || 0;
      const width = Number(parts[2]) || 0;
      const height = Number(parts[3]) || 0;
      const jpegBase64 = parts.slice(4).join(" ");
      return {
        changed: true,
        diffScore,
        width,
        height,
        jpegBase64,
        capturedAt
      };
    }

    throw new Error(raw.startsWith("ERR ") ? raw.slice(4) : `unexpected capture output: ${raw.slice(0, 80)}`);
  }

  async function ocrBase64(jpegBase64) {
    if (!jpegBase64) return { available: false, lines: [], text: "" };
    await ensureStarted();
    if (!ocrAvailable) return { available: false, lines: [], text: "" };
    const raw = await sendCommand(`OCR_B64 ${jpegBase64}`, 3000);
    if (raw === "OCR_UNAVAILABLE") {
      ocrAvailable = false;
      return { available: false, lines: [], text: "" };
    }
    if (raw.startsWith("OCR_OK ")) {
      const jsonStr = Buffer.from(raw.slice("OCR_OK ".length).trim(), "base64").toString("utf8");
      const parsed = JSON.parse(jsonStr);
      const lines = Array.isArray(parsed) ? parsed.map(s => String(s || "").trim()).filter(Boolean) : [];
      return { available: true, lines, text: lines.join("\n") };
    }
    return { available: ocrAvailable, lines: [], text: "" };
  }

  function warmUp() {
    if (process.platform !== "win32") return Promise.resolve();
    return ensureStarted().catch(() => {});
  }

  async function resetDiff() {
    if (!child) return;
    try {
      await sendCommand("RESET", 1500);
    } catch {}
  }

  function stop() {
    const proc = child;
    child = null;
    readyPromise = null;
    ocrAvailable = false;
    flushPendingWithError(new Error("screen-capture stopped"));
    if (!proc) return;
    try {
      if (proc.stdin.writable) proc.stdin.write("QUIT\n");
    } catch {}
    try { proc.kill(); } catch {}
  }

  return { captureRoi, ocrBase64, warmUp, resetDiff, stop };
}

module.exports = {
  createScreenCaptureWorker
};
