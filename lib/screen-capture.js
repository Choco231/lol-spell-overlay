const { spawn } = require("node:child_process");

function buildCaptureWorkerScript() {
  return `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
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

  public static string CaptureRoi(double xPct, double yPct, double wPct, double hPct, bool force, double diffThreshold) {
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

      // Downscale to max width 640px for fast, cheap, readable Vision AI input
      int outW = w;
      int outH = h;
      if (outW > 640) {
        outH = Math.Max(32, (int)Math.Round(h * (640.0 / outW)));
        outW = 640;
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
[Console]::Out.WriteLine("READY")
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
      $res = [RoiScreenCapturer]::CaptureRoi($xPct, $yPct, $wPct, $hPct, $force, $thresh)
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
          if (!isReady && trimmed === "READY") {
            isReady = true;
            clearTimeout(readyTimer);
            logger("screen-capture ROI worker ready");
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

  async function captureRoi(roi, { force = false, diffThreshold = 2.2 } = {}) {
    const xPct = Number(roi?.xPct ?? 0).toFixed(1);
    const yPct = Number(roi?.yPct ?? 54).toFixed(1);
    const wPct = Number(roi?.wPct ?? 36).toFixed(1);
    const hPct = Number(roi?.hPct ?? 36).toFixed(1);
    const capturedAt = Date.now();
    const raw = await sendCommand(
      `CAPTURE ${xPct} ${yPct} ${wPct} ${hPct} ${force ? 1 : 0} ${Number(diffThreshold).toFixed(2)}`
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
    flushPendingWithError(new Error("screen-capture stopped"));
    if (!proc) return;
    try {
      if (proc.stdin.writable) proc.stdin.write("QUIT\n");
    } catch {}
    try { proc.kill(); } catch {}
  }

  return { captureRoi, resetDiff, stop };
}

module.exports = {
  createScreenCaptureWorker
};
