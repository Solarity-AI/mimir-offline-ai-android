/**
 * Resolves the Bash that the shell-script tests run.
 *
 * On Windows a bare `bash` from PowerShell or cmd resolves to
 * C:\Windows\System32\bash.exe, the WSL launcher. It re-parses its command line,
 * drops backslashes from Windows paths and runs a different Linux userland, so
 * every `spawnSync('bash', [scriptPath])` fails for reasons unrelated to the
 * script under test (#288). Git Bash takes Windows paths as given.
 *
 * Lookup order on Windows: MIMIR_BASH, Git for Windows under the Program Files
 * folders, then the Git install that `git --exec-path` reports. Elsewhere: bash.
 */
const {execFileSync} = require('child_process');
const fs = require('fs');
const path = require('path');

const win = path.win32;

function gitInstallRoot(gitExecPath) {
  // e.g. C:/Program Files/Git/mingw64/libexec/git-core -> C:/Program Files/Git
  const parts = win.normalize(gitExecPath.trim()).split(win.sep);
  const idx = parts.findIndex(p =>
    /^(mingw64|mingw32|clangarm64|usr)$/i.test(p),
  );
  const root = idx > 0 ? parts.slice(0, idx).join(win.sep) : '';
  return root ? root : null;
}

function readGitExecPath() {
  try {
    return execFileSync('git', ['--exec-path'], {encoding: 'utf8'});
  } catch {
    return '';
  }
}

function resolveBash({
  platform = process.platform,
  env = process.env,
  exists = fs.existsSync,
  gitExecPath = readGitExecPath,
} = {}) {
  if (platform !== 'win32') {
    return 'bash';
  }
  if (env.MIMIR_BASH) {
    return env.MIMIR_BASH;
  }
  const roots = [
    env.ProgramW6432,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.LOCALAPPDATA && win.join(env.LOCALAPPDATA, 'Programs'),
    'C:\\Program Files',
  ].filter(Boolean);
  const fromRoots = roots
    .map(root => win.join(root, 'Git', 'bin', 'bash.exe'))
    .find(candidate => exists(candidate));
  if (fromRoots) {
    return fromRoots;
  }
  const gitRoot = gitInstallRoot(gitExecPath() || '');
  const found =
    gitRoot && exists(win.join(gitRoot, 'bin', 'bash.exe'))
      ? win.join(gitRoot, 'bin', 'bash.exe')
      : null;
  if (!found) {
    throw new Error(
      'Git Bash not found. The shell-script tests need Git for Windows Bash, not the WSL bash.exe. ' +
        'Install Git for Windows or set MIMIR_BASH to its bin\\bash.exe.',
    );
  }
  return found;
}

/**
 * A Windows path (C:\\x\\y) in the form Git Bash reads in PATH (/c/x/y).
 * Other platforms and paths without a drive letter pass through.
 */
function toBashPath(p, platform = process.platform) {
  if (platform !== 'win32') {
    return p;
  }
  const drive = /^([A-Za-z]):[\\/]?(.*)$/.exec(p);
  return drive
    ? `/${drive[1].toLowerCase()}/${drive[2].replace(/\\/g, '/')}`
    : p.replace(/\\/g, '/');
}

/**
 * Joins PATH lists for a Bash child. On Windows a Windows-style list (`;`)
 * joined with `:` is unreadable to Git Bash, so commands such as node are
 * not found (#288); each entry is converted and the list joined with `:`.
 */
function bashPathList(lists, platform = process.platform) {
  const sep = platform === 'win32' ? ';' : ':';
  return lists
    .flatMap(list => (list ? list.split(sep) : []))
    .filter(Boolean)
    .map(entry => toBashPath(entry, platform))
    .join(':');
}

module.exports = {resolveBash, gitInstallRoot, toBashPath, bashPathList};
