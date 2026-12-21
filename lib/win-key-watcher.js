const { spawn } = require("node:child_process");

const TRIGGER_KEY_VK_MAP = {
  Tab: 0x09,
  Enter: 0x0d,
  G: 0x47,
  V: 0x56,
  D: 0x44,
  F: 0x46,
  MouseMiddle: 0x04,
  Mouse4: 0x05,
  Mouse5: 0x06
};

function resolveTriggerEntries(keyNames) {
  const unique = [];
  const seen = new Set();
  for (const raw of Array.isArray(keyNames) ? keyNames : []) {
    const name = String(raw || "").trim();
    const vk = TRIGGER_KEY_VK_MAP[name];
    if (!vk || seen.has(name)) continue;
    seen.add(name);
    unique.push({ name, vk });
  }
  return unique;
}

function buildMultiKeyWatcherScript(entries) {
  const pairs = entries.map(e => `@("${e.name}", ${e.vk})`).join(", ");
  return `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class WinMultiKeyPoll {
  [DllImport("user32.dll")]
  public static extern short GetAsyncKeyState(int vKey);
  public static bool IsDown(int vk) {
    return (GetAsyncKeyState(vk) & 0x8000) != 0;
  }
}
"@
[Console]::Out.WriteLine("READY")
[Console]::Out.Flush()
$keys = @(${pairs})
$wasDown = @{}
foreach ($k in $keys) { $wasDown[$k[0]] = $false }
while ($true) {
  foreach ($k in $keys) {
    $name = $k[0]
    $vk = [int]$k[1]
    $down = [WinMultiKeyPoll]::IsDown($vk)
    if ($down -and -not $wasDown[$name]) {
      [Console]::Out.WriteLine("TRIGGER " + $name)
      [Console]::Out.Flush()
    }
    $wasDown[$name] = $down
  }
  Start-Sleep -Milliseconds 30
}
`;
}

function createMultiKeyTriggerWatcher({ onTrigger, logger = () => {} }) {
  let child = null;
  let activeKeysKey = "";

  function stop() {
    activeKeysKey = "";
    if (!child) return;
    const proc = child;
    child = null;
    try { proc.kill(); } catch {}
  }

  function start(keyNames) {
    const entries = resolveTriggerEntries(keyNames);
    const nextKey = entries.map(e => e.name).sort().join(",");
    if (nextKey && nextKey === activeKeysKey && child) return true;

    stop();
    if (process.platform !== "win32" || entries.length === 0) return false;

    const script = buildMultiKeyWatcherScript(entries);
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
      activeKeysKey = nextKey;

      let buffer = "";
      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", chunk => {
        buffer += chunk;
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (trimmed === "READY") {
            logger(`multi-key trigger watcher ready: [${nextKey}]`);
          } else if (trimmed.startsWith("TRIGGER ")) {
            const keyName = trimmed.slice("TRIGGER ".length).trim();
            if (keyName && typeof onTrigger === "function") onTrigger(keyName);
          }
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", errChunk => {
        const msg = errChunk.trim();
        if (msg && !msg.startsWith("#< CLIXML")) logger(`multi-key watcher stderr: ${msg}`);
      });

      proc.on("exit", code => {
        if (child === proc) {
          child = null;
          activeKeysKey = "";
          logger(`multi-key trigger watcher exited (${code})`);
        }
      });

      return true;
    } catch (error) {
      logger(`multi-key watcher spawn failed: ${error.message || error}`);
      stop();
      return false;
    }
  }

  return { start, stop };
}

module.exports = {
  TRIGGER_KEY_VK_MAP,
  resolveTriggerEntries,
  createMultiKeyTriggerWatcher
};
