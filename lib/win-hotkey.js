const { spawn } = require("node:child_process");

const MOUSE_VK_MAP = {
  mousemiddle: 0x04,
  mouse3: 0x04,
  mouse4: 0x05,
  mouse5: 0x06
};

const SPECIAL_KEY_VK_MAP = {
  capslock: 0x14,
  scrolllock: 0x91,
  pause: 0x13,
  printscreen: 0x2c,
  numlock: 0x90,
  hangul: 0x15,
  hanja: 0x19,
  volumemute: 0xad,
  volumedown: 0xae,
  volumeup: 0xaf,
  medianext: 0xb0,
  mediaprev: 0xb1,
  mediastop: 0xb2,
  mediaplaypause: 0xb3
};

const MODIFIER_VK_MAP = {
  control: 0x11,
  ctrl: 0x11,
  commandorcontrol: 0x11,
  alt: 0x12,
  shift: 0x10
};

function parseNativeHotkey(accelerator) {
  const raw = String(accelerator || "").trim();
  if (!raw) return null;

  const parts = raw.split("+").map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const mainToken = parts[parts.length - 1].toLowerCase();
  let mainVk = MOUSE_VK_MAP[mainToken] || SPECIAL_KEY_VK_MAP[mainToken];
  if (!mainVk) {
    const vkMatch = mainToken.match(/^vk_(?:0x)?([0-9a-f]{1,2})$/i);
    if (vkMatch) {
      const parsedVk = parseInt(vkMatch[1], 16);
      if (parsedVk >= 0x01 && parsedVk <= 0xfe) mainVk = parsedVk;
    }
  }
  if (!mainVk) return null;

  const modifierVks = [];
  for (let i = 0; i < parts.length - 1; i++) {
    const modVk = MODIFIER_VK_MAP[parts[i].toLowerCase()];
    if (!modVk) return null;
    if (!modifierVks.includes(modVk)) modifierVks.push(modVk);
  }

  return {
    accelerator: raw,
    mainVk,
    modifierVks,
    isMouse: Boolean(MOUSE_VK_MAP[mainToken])
  };
}

function isNativeHotkey(accelerator) {
  return Boolean(parseNativeHotkey(accelerator));
}

function buildWatcherScript(mainVk, modifierVks) {
  const modArrayLiteral = modifierVks.length > 0 ? modifierVks.join(",") : "";
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinKeyPoll {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
  public static bool IsDown(int vk) {
    return (GetAsyncKeyState(vk) & 0x8000) != 0;
  }
}
"@
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
$mainVk = ${mainVk}
$modVks = @(${modArrayLiteral})
$wasDown = $false
while ($true) {
  $down = [WinKeyPoll]::IsDown($mainVk)
  if ($down -and $modVks.Count -gt 0) {
    foreach ($mvk in $modVks) {
      if (-not [WinKeyPoll]::IsDown($mvk)) {
        $down = $false
        break
      }
    }
  }
  if ($down -and -not $wasDown) {
    [Console]::Out.WriteLine("PRESS")
    [Console]::Out.Flush()
  }
  $wasDown = $down
  Start-Sleep -Milliseconds 20
}
`;
}

function createWinHotkeyWatcher({ onTrigger, logger = () => {} }) {
  let child = null;
  let activeAccelerator = "";

  function stop() {
    activeAccelerator = "";
    if (!child) return;
    const target = child;
    child = null;
    try {
      target.kill();
    } catch {}
  }

  function start(accelerator) {
    stop();
    if (process.platform !== "win32") return false;
    const parsed = parseNativeHotkey(accelerator);
    if (!parsed) return false;

    const script = buildWatcherScript(parsed.mainVk, parsed.modifierVks);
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
      activeAccelerator = parsed.accelerator;

      let buffer = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", chunk => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === "READY") {
            logger(`win-hotkey watcher ready: ${parsed.accelerator}`);
          } else if (trimmed === "PRESS") {
            if (typeof onTrigger === "function") onTrigger(parsed.accelerator);
          }
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", errChunk => {
        const msg = errChunk.trim();
        if (msg && !msg.startsWith("#< CLIXML")) logger(`win-hotkey stderr: ${msg}`);
      });

      proc.on("exit", code => {
        if (child === proc) {
          child = null;
          activeAccelerator = "";
          logger(`win-hotkey exited (${code})`);
        }
      });

      return true;
    } catch (error) {
      logger(`win-hotkey spawn failed: ${error.message || error}`);
      stop();
      return false;
    }
  }

  function getActive() {
    return activeAccelerator;
  }

  return { start, stop, getActive };
}

module.exports = {
  parseNativeHotkey,
  isNativeHotkey,
  createWinHotkeyWatcher
};
