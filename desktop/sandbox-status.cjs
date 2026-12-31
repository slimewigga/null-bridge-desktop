const { execFile } = require('node:child_process');
const { join } = require('node:path');
const { promisify } = require('node:util');

const run = promisify(execFile);

async function readSandboxStatus() {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return 'unknown';
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = "$ErrorActionPreference='Stop'; (Get-WindowsOptionalFeature -Online -FeatureName 'Containers-DisposableClientVM').State.ToString()";
  try {
    const { stdout } = await run(powershell, ['-NoLogo','-NoProfile','-NonInteractive','-Command',script], {
      windowsHide:true, timeout:15000, maxBuffer:4096,
      env:{SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP, TMP:process.env.TMP}
    });
    const state = stdout.trim();
    if (state === 'Enabled') return 'enabled';
    if (state === 'Disabled') return 'disabled';
    if (state === 'EnablePending' || state === 'DisablePending') return 'pending';
  } catch { /* Feature queries may be unavailable without elevation. */ }
  return 'unknown';
}

module.exports = { readSandboxStatus };
