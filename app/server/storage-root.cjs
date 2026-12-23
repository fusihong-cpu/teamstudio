'use strict';
// Cross-platform storage root resolver.
// On Windows, preserves exact %STUDIO_STORAGE_ROOT% || %LOCALAPPDATA% semantics.
// On macOS/Linux, falls back to standard user data directories when LOCALAPPDATA is unset.
const os = require('node:os');
const path = require('node:path');

function resolveStorageRoot() {
  if (process.env.STUDIO_STORAGE_ROOT) return process.env.STUDIO_STORAGE_ROOT;
  if (process.env.LOCALAPPDATA) return process.env.LOCALAPPDATA;
  if (process.platform === 'win32') return '';
  const home = os.homedir();
  if (!home || !path.isAbsolute(home)) return '';
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support');
  const xdg = process.env.XDG_DATA_HOME;
  return xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share');
}

function bootstrapPosixEnv() {
  if (process.platform === 'win32') return;
  const home = os.homedir();
  if (home && path.isAbsolute(home)) {
    if (!process.env.USERPROFILE) process.env.USERPROFILE = home;
    if (!process.env.APPDATA) process.env.APPDATA = path.join(home, '.config');
  }
  if (!process.env.LOCALAPPDATA) {
    const root = resolveStorageRoot();
    if (root) process.env.LOCALAPPDATA = root;
  }
}

module.exports = { resolveStorageRoot, bootstrapPosixEnv };
