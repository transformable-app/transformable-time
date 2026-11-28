import { app } from 'electron';
import { mkdir, writeFile, unlink, access } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const label = 'app.transformable.time.scan';
const path = () => join(homedir(), 'Library', 'LaunchAgents', label + '.plist');
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
  );
export async function backgroundEnabled() {
  try {
    await access(path());
    return true;
  } catch {
    return false;
  }
}
export async function background(enabled: boolean) {
  if (process.platform !== 'darwin')
    throw new Error('Background scheduling is currently available on macOS.');
  if (!app.isPackaged && enabled)
    throw new Error(
      'Enable background scans from the packaged app after moving it to Applications.',
    );
  const domain = `gui/${process.getuid!()}`;
  if (!enabled) {
    await exec('/bin/launchctl', ['bootout', `${domain}/${label}`]).catch(() => {});
    await unlink(path()).catch(() => {});
    return;
  }
  const executable = process.execPath;
  const xml = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${escape(executable)}</string><string>--headless-scan</string><string>--scheduled</string></array><key>StartInterval</key><integer>300</integer><key>RunAtLoad</key><true/><key>ProcessType</key><string>Background</string><key>LimitLoadToSessionType</key><string>Aqua</string></dict></plist>`;
  await mkdir(join(homedir(), 'Library', 'LaunchAgents'), { recursive: true });
  await writeFile(path(), xml, { mode: 0o600 });
  try {
    await exec('/bin/launchctl', ['bootstrap', domain, path()]);
  } catch {
    await unlink(path()).catch(() => {});
    throw new Error(
      'macOS could not register the background scanner. Check Login Items permissions.',
    );
  }
}
