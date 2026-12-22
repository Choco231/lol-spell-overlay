const { spawn } = require("node:child_process");

const SINGLE_KEY_VK_MAP = {
  // Mouse buttons (all 5)
  mouseleft: { name: "MouseLeft", vk: 0x01 },
  mouseright: { name: "MouseRight", vk: 0x02 },
  mousemiddle: { name: "MouseMiddle", vk: 0x04 },
  mouse3: { name: "MouseMiddle", vk: 0x04 },
  mouse4: { name: "Mouse4", vk: 0x05 },
  mouse5: { name: "Mouse5", vk: 0x06 },

  // Modifiers
  control: { name: "Control", vk: 0x11 },
  ctrl: { name: "Control", vk: 0x11 },
  alt: { name: "Alt", vk: 0x12 },
  shift: { name: "Shift", vk: 0x10 },

  // Common keyboard keys
  tab: { name: "Tab", vk: 0x09 },
  enter: { name: "Enter", vk: 0x0d },
  return: { name: "Enter", vk: 0x0d },
  space: { name: "Space", vk: 0x20 },
  capslock: { name: "CapsLock", vk: 0x14 },
  backquote: { name: "`", vk: 0xc0 },
  "`": { name: "`", vk: 0xc0 },
  insert: { name: "Insert", vk: 0x2d },
  delete: { name: "Delete", vk: 0x2e },
  home: { name: "Home", vk: 0x24 },
  end: { name: "End", vk: 0x23 },
  pageup: { name: "PageUp", vk: 0x21 },
  pagedown: { name: "PageDown", vk: 0x22 },
  minus: { name: "-", vk: 0xbd },
  "-": { name: "-", vk: 0xbd },
  equal: { name: "=", vk: 0xbb },
  "=": { name: "=", vk: 0xbb },
  bracketleft: { name: "[", vk: 0xdb },
  "[": { name: "[", vk: 0xdb },
  bracketright: { name: "]", vk: 0xdd },
  "]": { name: "]", vk: 0xdd },
  semicolon: { name: ";", vk: 0xba },
  ";": { name: ";", vk: 0xba },
  quote: { name: "'", vk: 0xde },
  "'": { name: "'", vk: 0xde },
  comma: { name: ",", vk: 0xbc },
  ",": { name: ",", vk: 0xbc },
  period: { name: ".", vk: 0xbe },
  ".": { name: ".", vk: 0xbe },
  slash: { name: "/", vk: 0xbf },
  "/": { name: "/", vk: 0xbf },
  backslash: { name: "\\", vk: 0xdc },
  "\\": { name: "\\", vk: 0xdc },
  backspace: { name: "Backspace", vk: 0x08 },
  printscreen: { name: "PrintScreen", vk: 0x2c },
  scrolllock: { name: "ScrollLock", vk: 0x91 },
  pause: { name: "Pause", vk: 0x13 },
  numlock: { name: "NumLock", vk: 0x90 },
  up: { name: "Up", vk: 0x26 },
  down: { name: "Down", vk: 0x28 },
  left: { name: "Left", vk: 0x25 },
  right: { name: "Right", vk: 0x27 },
  hangul: { name: "Hangul", vk: 0x15 },
  hanja: { name: "Hanja", vk: 0x19 },
  win: { name: "Win", vk: 0x5b },
  contextmenu: { name: "Menu", vk: 0x5d },
  volumemute: { name: "VolumeMute", vk: 0xad },
  volumedown: { name: "VolumeDown", vk: 0xae },
  volumeup: { name: "VolumeUp", vk: 0xaf },
  medianext: { name: "MediaNext", vk: 0xb0 },
  mediaprev: { name: "MediaPrev", vk: 0xb1 },
  mediastop: { name: "MediaStop", vk: 0xb2 },
  mediaplaypause: { name: "MediaPlayPause", vk: 0xb3 },
  numadd: { name: "Num+", vk: 0x6b },
  "num+": { name: "Num+", vk: 0x6b },
  numsub: { name: "Num-", vk: 0x6d },
  "num-": { name: "Num-", vk: 0x6d },
  nummul: { name: "Num*", vk: 0x6a },
  "num*": { name: "Num*", vk: 0x6a },
  numdiv: { name: "Num/", vk: 0x6f },
  "num/": { name: "Num/", vk: 0x6f },
  numdot: { name: "Num.", vk: 0x6e },
  "num.": { name: "Num.", vk: 0x6e }
};

// A-Z
for (let code = 65; code <= 90; code++) {
  const ch = String.fromCharCode(code);
  SINGLE_KEY_VK_MAP[ch.toLowerCase()] = { name: ch, vk: code };
}
// 0-9
for (let d = 0; d <= 9; d++) {
  SINGLE_KEY_VK_MAP[String(d)] = { name: String(d), vk: 0x30 + d };
  SINGLE_KEY_VK_MAP[`num${d}`] = { name: `Num${d}`, vk: 0x60 + d };
}
// F1-F24
for (let f = 1; f <= 24; f++) {
  SINGLE_KEY_VK_MAP[`f${f}`] = { name: `F${f}`, vk: 0x6f + f };
}

const DISALLOWED_SOLO_KEYS = new Set(["MouseLeft", "MouseRight"]);

function resolveSingleKey(token) {
  const raw = String(token || "").trim();
  const key = raw.toLowerCase();
  if (SINGLE_KEY_VK_MAP[key]) return SINGLE_KEY_VK_MAP[key];

  // Generic Windows Virtual-Key fallback (e.g. VK_AF, VK_0xAF) so any OS-visible key works
  const vkMatch = raw.match(/^vk_(?:0x)?([0-9a-f]{1,2})$/i);
  if (vkMatch) {
    const vk = parseInt(vkMatch[1], 16);
    if (vk >= 0x01 && vk <= 0xfe) {
      return { name: `VK_${vk.toString(16).toUpperCase().padStart(2, "0")}`, vk };
    }
  }
  return null;
}

function normalizeTriggerCombo(comboStr) {
  const parts = String(comboStr || "")
    .split("+")
    .map(p => p.trim())
    .filter(Boolean);

  if (parts.length === 0 || parts.length > 3) return null;

  const resolved = [];
  const seenNames = new Set();
  for (const part of parts) {
    const entry = resolveSingleKey(part);
    if (!entry) return null;
    if (seenNames.has(entry.name)) continue;
    seenNames.add(entry.name);
    resolved.push(entry);
  }

  if (resolved.length === 0 || resolved.length > 3) return null;
  if (resolved.length === 1 && DISALLOWED_SOLO_KEYS.has(resolved[0].name)) {
    return null;
  }

  return {
    name: resolved.map(r => r.name).join("+"),
    vks: resolved.map(r => r.vk)
  };
}

function resolveTriggerEntries(combos) {
  const unique = [];
  const seen = new Set();
  for (const raw of Array.isArray(combos) ? combos : []) {
    const parsed = normalizeTriggerCombo(raw);
    if (!parsed) continue;
    // Canonical dedupe key ignoring key order (e.g. Tab+MouseLeft === MouseLeft+Tab)
    const canonical = [...parsed.vks].sort((a, b) => a - b).join(",");
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    unique.push(parsed);
  }
  return unique;
}

function buildMultiComboWatcherScript(entries) {
  const comboDefs = entries
    .map(e => `[PSCustomObject]@{ Name = "${e.name.replace(/"/g, "")}"; Vks = [int[]]@(${e.vks.join(",")}) }`)
    .join(",\n  ");

  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Globalization;
using System.Runtime.InteropServices;
public static class WinComboPoll {
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")]
  public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")]
  public static extern bool GetCursorPos(out POINT lpPoint);
  [DllImport("user32.dll")]
  public static extern int GetSystemMetrics(int nIndex);
  public static void Init() {
    try { SetProcessDPIAware(); } catch {}
  }
  public static bool IsDown(int vk) {
    return (GetAsyncKeyState(vk) & 0x8000) != 0;
  }
  public static string CursorPct() {
    POINT pt;
    if (!GetCursorPos(out pt)) return "";
    int sw = Math.Max(1, GetSystemMetrics(0));
    int sh = Math.Max(1, GetSystemMetrics(1));
    double xp = Math.Max(0.0, Math.Min(100.0, (pt.X * 100.0) / sw));
    double yp = Math.Max(0.0, Math.Min(100.0, (pt.Y * 100.0) / sh));
    return xp.ToString("F2", CultureInfo.InvariantCulture) + " " + yp.ToString("F2", CultureInfo.InvariantCulture);
  }
}
"@
[WinComboPoll]::Init()
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
$combos = @(
  ${comboDefs}
)
$wasDown = @{}
foreach ($c in $combos) { $wasDown[$c.Name] = $false }
while ($true) {
  foreach ($c in $combos) {
    $name = $c.Name
    $allDown = $true
    foreach ($vk in $c.Vks) {
      if (-not [WinComboPoll]::IsDown([int]$vk)) {
        $allDown = $false
        break
      }
    }
    if ($allDown -and -not $wasDown[$name]) {
      $pos = [WinComboPoll]::CursorPct()
      if ($pos) {
        [Console]::Out.WriteLine("TRIGGER " + $name + " " + $pos)
      } else {
        [Console]::Out.WriteLine("TRIGGER " + $name)
      }
      [Console]::Out.Flush()
    }
    $wasDown[$name] = $allDown
  }
  Start-Sleep -Milliseconds 25
}
`;
}

function createMultiKeyTriggerWatcher({ onTrigger, logger = () => {} }) {
  let child = null;
  let activeSignature = "";

  function stop() {
    activeSignature = "";
    if (!child) return;
    const proc = child;
    child = null;
    try { proc.kill(); } catch {}
  }

  function start(combos) {
    const entries = resolveTriggerEntries(combos);
    const nextSig = entries.map(e => e.name).sort().join("|");
    if (nextSig && nextSig === activeSignature && child) return true;

    stop();
    if (process.platform !== "win32" || entries.length === 0) return false;

    const script = buildMultiComboWatcherScript(entries);
    const encoded = Buffer.from(script, "utf16le").toString("base64");

    try {
      const proc = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
        {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true
        }
      );
      child = proc;
      activeSignature = nextSig;

      let buffer = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", chunk => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === "READY") {
            logger(`multi-combo trigger watcher ready: [${nextSig}]`);
          } else if (trimmed.startsWith("TRIGGER ")) {
            const parts = trimmed.slice("TRIGGER ".length).trim().split(/\s+/);
            const comboName = parts[0] || "";
            const xPct = parts.length >= 3 ? Number(parts[1]) : NaN;
            const yPct = parts.length >= 3 ? Number(parts[2]) : NaN;
            const cursor = Number.isFinite(xPct) && Number.isFinite(yPct) ? { xPct, yPct } : null;
            if (comboName && typeof onTrigger === "function") onTrigger(comboName, { cursor });
          }
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", errChunk => {
        const msg = errChunk.trim();
        if (msg && !msg.startsWith("#< CLIXML")) logger(`multi-combo watcher stderr: ${msg}`);
      });

      proc.on("exit", code => {
        if (child === proc) {
          child = null;
          activeSignature = "";
          logger(`multi-combo trigger watcher exited (${code})`);
        }
      });

      return true;
    } catch (error) {
      logger(`multi-combo watcher spawn failed: ${error.message || error}`);
      stop();
      return false;
    }
  }

  return { start, stop };
}

module.exports = {
  SINGLE_KEY_VK_MAP,
  resolveSingleKey,
  normalizeTriggerCombo,
  resolveTriggerEntries,
  buildMultiComboWatcherScript,
  createMultiKeyTriggerWatcher
};
