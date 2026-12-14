#!/usr/bin/env node
/**
 * Antigravity 配置同步核心脚本 (零外部依赖 ESM)
 * 支持子命令:
 *   init | verify-auth | status | diff | push | pull | backups | rollback | doctor
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PLUGIN_NAME = 'agy-config-sync';
const HOME_TOKEN = '{{AGY_HOME}}';
const PYTHON_TOKEN = '{{AGY_PYTHON}}';
const DEFAULT_EMAIL = '350018192@qq.com';
const MAX_BACKUPS = 10;

const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.pdf', '.zip', '.gz', '.tar', '.tgz', '.7z', '.rar',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.mp3', '.mp4', '.mov', '.avi', '.wav', '.webm',
  '.exe', '.dll', '.so', '.dylib', '.node', '.bin', '.wasm',
  '.pb', '.db', '.sqlite', '.sqlite3',
]);

const DEFAULT_SYNC_CONFIG = {
  schemaVersion: 1,
  excludePlugins: [PLUGIN_NAME],
  excludeDirs: ['node_modules', '.git', '.vite', '__pycache__', '.pytest_cache'],
  excludeFiles: ['.DS_Store', 'Thumbs.db', '.agy-install.json'],
  excludePatterns: ['*.log', '*.tmp', '*.pem', '*.key', '*.p12', '*.pfx'],
  extraExcludePatterns: [],
  secretScanAllowPaths: [],
  postPullSetupPlugins: [],
  maxLocalBinFileBytes: 1048576,
};

const SECRET_RULES = [
  { name: 'GitHub Token (ghp_)', regex: new RegExp('gh' + 'p_[A-Za-z0-9_]{20,}') },
  { name: 'GitHub Fine-grained PAT (github_pat_)', regex: new RegExp('github_' + 'pat_[A-Za-z0-9_]{20,}') },
  { name: 'GitHub OAuth Token (gho_)', regex: new RegExp('gh' + 'o_[A-Za-z0-9_]{20,}') },
  { name: 'Anthropic API Key (sk-ant-)', regex: new RegExp('sk-' + 'ant-[A-Za-z0-9_-]{16,}') },
  { name: 'OpenAI / Generic Secret Key (sk-)', regex: new RegExp('sk-(?:proj-)?[A-Za-z0-9_-]{24,}') },
  { name: 'Google API Key (AIza)', regex: new RegExp('AI' + 'za[0-9A-Za-z_-]{35}') },
  { name: 'AWS Access Key (AKIA)', regex: new RegExp('AK' + 'IA[0-9A-Z]{16}') },
  { name: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/ },
  { name: 'Slack Token (xox)', regex: /xox[baprs]-[0-9A-Za-z-]{10,}/ },
];

// ---------------------------------------------------------------------------
// Path & Environment Helpers
// ---------------------------------------------------------------------------

function getHomeDir() {
  return os.homedir();
}

function getPaths(repoDirOverride = null) {
  const homeDir = getHomeDir();
  const geminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const geminiAntigravityDir = path.join(homeDir, '.gemini', 'antigravity');
  const pluginDataDir = path.join(geminiAntigravityDir, 'plugin_data', PLUGIN_NAME);
  const configPath = path.join(pluginDataDir, 'config.json');
  const statePath = path.join(pluginDataDir, 'state.json');
  const backupsRoot = path.join(pluginDataDir, 'backups');
  const defaultRepoDir = path.join(geminiAntigravityDir, 'sync-repo');

  let storedConfig = {};
  if (fs.existsSync(configPath)) {
    try {
      storedConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch {
      storedConfig = {};
    }
  }

  // If running directly from a repo checkout and no config exists, detect parent repo
  const candidateCheckoutRoot = path.resolve(__dirname, '..', '..');
  const hasCheckoutMarker = fs.existsSync(path.join(candidateCheckoutRoot, 'sync-config.json'))
    && fs.existsSync(path.join(candidateCheckoutRoot, 'plugin', 'plugin.json'));

  const repoDir = path.resolve(
    repoDirOverride
    || storedConfig.repoDir
    || (hasCheckoutMarker ? candidateCheckoutRoot : defaultRepoDir),
  );

  return {
    homeDir,
    geminiConfigDir,
    geminiPluginsDir: path.join(geminiConfigDir, 'plugins'),
    geminiSkillsDir: path.join(geminiConfigDir, 'skills'),
    geminiRulesDir: path.join(geminiConfigDir, 'rules'),
    geminiHooksPath: path.join(geminiConfigDir, 'hooks.json'),
    geminiMcpPath: path.join(geminiConfigDir, 'mcp_config.json'),
    agentsSkillsDir: path.join(homeDir, '.agents', 'skills'),
    localBinDir: path.join(homeDir, '.local', 'bin'),
    pluginInstallDir: path.join(geminiConfigDir, 'plugins', PLUGIN_NAME),
    pluginDataDir,
    configPath,
    statePath,
    backupsRoot,
    defaultRepoDir,
    repoDir,
    backupDir: path.join(repoDir, 'backup'),
    repoPluginDir: path.join(repoDir, 'plugin'),
    syncConfigPath: path.join(repoDir, 'sync-config.json'),
    storedConfig,
  };
}

function loadSyncConfig(syncConfigPath) {
  let userCfg = {};
  if (fs.existsSync(syncConfigPath)) {
    try {
      userCfg = JSON.parse(fs.readFileSync(syncConfigPath, 'utf8'));
    } catch (err) {
      throw new Error(`解析 sync-config.json 失败 (${syncConfigPath}): ${err.message}`);
    }
  }
  const merged = {
    ...DEFAULT_SYNC_CONFIG,
    ...userCfg,
    excludePlugins: Array.from(new Set([...(DEFAULT_SYNC_CONFIG.excludePlugins || []), ...(userCfg.excludePlugins || [])])),
    excludeDirs: Array.from(new Set([...(DEFAULT_SYNC_CONFIG.excludeDirs || []), ...(userCfg.excludeDirs || [])])),
    excludeFiles: Array.from(new Set([...(DEFAULT_SYNC_CONFIG.excludeFiles || []), ...(userCfg.excludeFiles || [])])),
    excludePatterns: Array.from(new Set([...(DEFAULT_SYNC_CONFIG.excludePatterns || []), ...(userCfg.excludePatterns || [])])),
    extraExcludePatterns: userCfg.extraExcludePatterns || [],
    secretScanAllowPaths: Array.from(new Set([...(DEFAULT_SYNC_CONFIG.secretScanAllowPaths || []), ...(userCfg.secretScanAllowPaths || [])])),
    postPullSetupPlugins: Array.from(new Set([...(DEFAULT_SYNC_CONFIG.postPullSetupPlugins || []), ...(userCfg.postPullSetupPlugins || [])])),
  };
  return merged;
}

function loadState(statePath) {
  if (!fs.existsSync(statePath)) return { syncedLocalBinFiles: [], pluginLockHashes: {} };
  try {
    const data = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return {
      syncedLocalBinFiles: Array.isArray(data.syncedLocalBinFiles) ? data.syncedLocalBinFiles : [],
      pluginLockHashes: data.pluginLockHashes && typeof data.pluginLockHashes === 'object' ? data.pluginLockHashes : {},
      lastPullAt: data.lastPullAt || null,
      lastPushAt: data.lastPushAt || null,
    };
  } catch {
    return { syncedLocalBinFiles: [], pluginLockHashes: {} };
  }
}

function saveJsonSecure(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // ignore chmod errors on unsupported fs
    }
  }
}

// ---------------------------------------------------------------------------
// CLI Parsing & Prompts
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith('-') ? args[0] : 'help';
  const rest = cmd === 'help' && (!args[0] || args[0].startsWith('-')) ? args : args.slice(1);
  const flags = {};
  const positionals = [];

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
    } else if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
      } else {
        const key = token.slice(2);
        const next = rest[i + 1];
        if (next !== undefined && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(token);
    }
  }
  return { cmd, flags, positionals };
}

function askPrompt(question, { hidden = false, defaultValue = '' } = {}) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error(`非交互终端无法提示输入: ${question}`));
      return;
    }
    const label = defaultValue ? `${question} [${defaultValue}]: ` : `${question}: `;
    if (!hidden) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question(label, (answer) => {
        rl.close();
        const trimmed = answer.trim();
        resolve(trimmed || defaultValue);
      });
      return;
    }

    // Hidden input (password / PAT) without echoing characters
    process.stdout.write(label);
    const stdin = process.stdin;
    const wasRaw = Boolean(stdin.isRaw);
    let value = '';
    stdin.resume();
    if (typeof stdin.setRawMode === 'function') {
      stdin.setRawMode(true);
    }

    const cleanup = () => {
      stdin.removeListener('data', onData);
      if (typeof stdin.setRawMode === 'function') {
        stdin.setRawMode(wasRaw);
      }
      stdin.pause();
    };

    const onData = (chunk) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          process.stdout.write('\n');
          cleanup();
          resolve(value.trim() || defaultValue);
          return;
        }
        if (ch === '\u0003') {
          process.stdout.write('\n');
          cleanup();
          reject(new Error('用户取消输入'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
        } else {
          value += ch;
        }
      }
    };
    stdin.on('data', onData);
  });
}

async function confirmAction(message, autoYes) {
  if (autoYes) return true;
  if (!process.stdin.isTTY) {
    throw new Error('非交互模式执行变更操作必须显式传入 --yes（请先执行 status/diff 或 --dry-run 确认变更）。');
  }
  const ans = await askPrompt(`${message} (输入 y/yes 确认)`, { defaultValue: 'n' });
  return /^y(es)?$/i.test(ans);
}

// ---------------------------------------------------------------------------
// Git & Credential Helpers (never embeds PAT in URL or CLI args)
// ---------------------------------------------------------------------------

function runGit(args, { cwd = undefined, env = {}, input = undefined, allowFailure = false } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    input,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  if (res.status !== 0 && !allowFailure) {
    const errText = (res.stderr || res.stdout || '').trim();
    throw new Error(`git ${args.join(' ')} 失败 (exit ${res.status}): ${errText}`);
  }
  return res;
}

function createAskpassHelper() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-askpass-'));
  if (process.platform === 'win32') {
    const scriptPath = path.join(tmpDir, 'askpass.cmd');
    fs.writeFileSync(
      scriptPath,
      '@echo off\r\necho %~1 | findstr /i "username" >nul\r\nif %errorlevel%==0 (\r\n  echo %AGY_GIT_USER%\r\n) else (\r\n  echo %AGY_GIT_PASS%\r\n)\r\n',
      'utf8',
    );
    return {
      scriptPath,
      cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
    };
  }
  const scriptPath = path.join(tmpDir, 'askpass.sh');
  fs.writeFileSync(
    scriptPath,
    '#!/bin/sh\ncase "$1" in\n  *Username*|*username*) printf "%s\\n" "$AGY_GIT_USER" ;;\n  *) printf "%s\\n" "$AGY_GIT_PASS" ;;\nesac\n',
    { mode: 0o700 },
  );
  fs.chmodSync(scriptPath, 0o700);
  return {
    scriptPath,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function verifyRepoCredentials(repoUrl, username, password) {
  const askpass = createAskpassHelper();
  try {
    const res = runGit(['ls-remote', '--heads', repoUrl], {
      allowFailure: true,
      env: {
        GIT_TERMINAL_PROMPT: '0',
        GIT_ASKPASS: askpass.scriptPath,
        AGY_GIT_USER: username,
        AGY_GIT_PASS: password,
      },
    });
    if (res.status !== 0) {
      const detail = (res.stderr || res.stdout || '').trim();
      throw new Error(`仓库鉴权校验失败，请检查仓库地址、GitHub 账号与 PAT 密码权限。\n详情: ${detail}`);
    }
  } finally {
    askpass.cleanup();
  }
}

function saveCredentialToSystemHelper(repoUrl, username, password) {
  let parsed;
  try {
    parsed = new URL(repoUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }
  const protocol = parsed.protocol.replace(':', '');
  const payload = [
    `protocol=${protocol}`,
    `host=${parsed.host}`,
    `username=${username}`,
    `password=${password}`,
    '',
    '',
  ].join('\n');
  const res = runGit(['credential', 'approve'], { input: payload, allowFailure: true });
  return res.status === 0;
}

function getRepoRemoteUrl(repoDir) {
  if (!fs.existsSync(path.join(repoDir, '.git'))) return null;
  const res = runGit(['remote', 'get-url', 'origin'], { cwd: repoDir, allowFailure: true });
  return res.status === 0 ? res.stdout.trim() : null;
}

// ---------------------------------------------------------------------------
// File Matching, Normalization & Secret Scanning
// ---------------------------------------------------------------------------

function globToRegExp(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

function shouldExcludeName(name, relPath, isDir, syncCfg) {
  if (isDir && syncCfg.excludeDirs.includes(name)) return true;
  if (!isDir && syncCfg.excludeFiles.includes(name)) return true;
  const patterns = [...syncCfg.excludePatterns, ...syncCfg.extraExcludePatterns];
  for (const pat of patterns) {
    const re = globToRegExp(pat);
    if (re.test(name) || re.test(relPath)) return true;
  }
  return false;
}

function isSensitiveEnvFilename(name) {
  return name === '.env' || name.startsWith('.env.');
}

function isTextBuffer(filePath, buf) {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return false;
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i += 1) {
    if (buf[i] === 0) return false;
  }
  return true;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

let cachedPythonCommand = null;

function detectPythonCommand() {
  if (cachedPythonCommand) return cachedPythonCommand;
  if (process.platform === 'win32') {
    const pyRes = spawnSync('python', ['--version'], { encoding: 'utf8', shell: true });
    if (pyRes.status === 0) {
      cachedPythonCommand = 'python';
      return cachedPythonCommand;
    }
    const launcherRes = spawnSync('py', ['-3', '--version'], { encoding: 'utf8', shell: true });
    if (launcherRes.status === 0) {
      cachedPythonCommand = 'py -3';
      return cachedPythonCommand;
    }
    cachedPythonCommand = 'python';
    return cachedPythonCommand;
  }
  if (fs.existsSync('/usr/bin/python3')) {
    cachedPythonCommand = '/usr/bin/python3';
    return cachedPythonCommand;
  }
  const py3Res = spawnSync('python3', ['--version'], { encoding: 'utf8' });
  cachedPythonCommand = py3Res.status === 0 ? 'python3' : 'python3';
  return cachedPythonCommand;
}

function isHooksJsonPath(relPath) {
  return relPath === 'hooks/hooks.json' || relPath.endsWith('/hooks.json');
}

function normalizeContent(text, homeDir, relPath = '') {
  let out = text;
  if (homeDir && homeDir.length > 1) {
    const variants = new Set([homeDir]);
    if (homeDir.includes('\\')) {
      variants.add(homeDir.replace(/\\/g, '\\\\'));
      variants.add(homeDir.replace(/\\/g, '/'));
    }
    // Replace longer variants first (e.g. C:\\Users\\name before C:\Users\name)
    const sorted = Array.from(variants).sort((a, b) => b.length - a.length);
    for (const v of sorted) {
      out = out.replace(new RegExp(escapeRegExp(v), 'g'), HOME_TOKEN);
    }
  }
  if (isHooksJsonPath(relPath)) {
    for (const pyBin of ['/usr/bin/python3', '/usr/local/bin/python3', '/opt/homebrew/bin/python3']) {
      out = out.split(pyBin).join(PYTHON_TOKEN);
    }
  }
  return out;
}

function denormalizeContent(text, targetHome, relPath) {
  let out = text;
  const isJson = relPath.toLowerCase().endsWith('.json');
  if (out.includes(HOME_TOKEN)) {
    const replacement = isJson
      ? JSON.stringify(targetHome).slice(1, -1)
      : targetHome;
    out = out.split(HOME_TOKEN).join(replacement);
  }
  if (out.includes(PYTHON_TOKEN)) {
    const pyCmd = detectPythonCommand();
    const pyReplacement = isJson ? JSON.stringify(pyCmd).slice(1, -1) : pyCmd;
    out = out.split(PYTHON_TOKEN).join(pyReplacement);
  }
  return out;
}

function isExecutableFile(filePath, stat) {
  if (process.platform === 'win32') {
    const ext = path.extname(filePath).toLowerCase();
    return ext === '.sh' || ext === '.py';
  }
  return (stat.mode & 0o111) !== 0;
}

function scanBufferForSecrets(relPath, buf) {
  if (!isTextBuffer(relPath, buf)) return [];
  const text = buf.toString('utf8');
  const hits = [];
  for (const rule of SECRET_RULES) {
    if (rule.regex.test(text)) {
      hits.push(rule.name);
    }
  }
  return hits;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function toPosixPath(p) {
  return p.split(path.sep).join('/');
}

/**
 * Collect referenced ~/.local/bin/<name> scripts from hooks.json and rules/*.md
 */
function discoverReferencedLocalBinFiles(paths, syncCfg) {
  const candidates = new Set();
  const textsToScan = [];

  if (fs.existsSync(paths.geminiHooksPath)) {
    textsToScan.push(fs.readFileSync(paths.geminiHooksPath, 'utf8'));
  }
  if (fs.existsSync(paths.geminiRulesDir)) {
    for (const entry of fs.readdirSync(paths.geminiRulesDir, { withFileTypes: true })) {
      if (entry.isFile() && /\.(md|txt|json)$/i.test(entry.name)) {
        textsToScan.push(fs.readFileSync(path.join(paths.geminiRulesDir, entry.name), 'utf8'));
      }
    }
  }

  const homeEscaped = escapeRegExp(paths.homeDir);
  const homeForwardEscaped = escapeRegExp(paths.homeDir.replace(/\\/g, '/'));
  const homeJsonEscaped = escapeRegExp(paths.homeDir.replace(/\\/g, '\\\\'));
  const refRegex = new RegExp(
    `(?:~|\\$\\{?HOME\\}?|%USERPROFILE%|${homeEscaped}|${homeForwardEscaped}|${homeJsonEscaped})[/\\\\]+\\.local[/\\\\]+bin[/\\\\]+([A-Za-z0-9._-]+)`,
    'g',
  );

  for (const text of textsToScan) {
    let match;
    while ((match = refRegex.exec(text)) !== null) {
      if (match[1]) candidates.add(match[1]);
    }
  }

  const resolved = [];
  const maxBytes = syncCfg.maxLocalBinFileBytes || 1048576;
  for (const name of Array.from(candidates).sort()) {
    const fullPath = path.join(paths.localBinDir, name);
    if (!fs.existsSync(fullPath)) continue;
    const stat = fs.lstatSync(fullPath);
    if (!stat.isFile()) continue;
    if (stat.size > maxBytes) continue;
    const rawBuf = fs.readFileSync(fullPath);
    if (!isTextBuffer(fullPath, rawBuf)) continue;
    resolved.push({ name, fullPath, stat, rawBuf });
  }
  return resolved;
}

/**
 * Walk a local directory into normalized entries map: relPath -> { buffer, executable, rawBuffer }
 */
function walkDirToEntries(baseDir, logicalPrefix, syncCfg, homeDir, entries, envBlockers) {
  if (!fs.existsSync(baseDir)) return;

  function recurse(currentDir, relSub) {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      const full = path.join(currentDir, d.name);
      const nextRelSub = relSub ? `${relSub}/${d.name}` : d.name;
      const logicalRel = `${logicalPrefix}/${nextRelSub}`;

      if (d.isSymbolicLink()) continue;

      if (d.isDirectory()) {
        if (shouldExcludeName(d.name, logicalRel, true, syncCfg)) continue;
        recurse(full, nextRelSub);
      } else if (d.isFile()) {
        if (isSensitiveEnvFilename(d.name)) {
          envBlockers.push(full);
          continue;
        }
        if (shouldExcludeName(d.name, logicalRel, false, syncCfg)) continue;
        const stat = fs.statSync(full);
        const rawBuf = fs.readFileSync(full);
        const text = isTextBuffer(full, rawBuf);
        const outBuf = text ? Buffer.from(normalizeContent(rawBuf.toString('utf8'), homeDir, logicalRel), 'utf8') : rawBuf;
        entries.set(logicalRel, {
          relPath: logicalRel,
          sourcePath: full,
          buffer: outBuf,
          rawBuffer: rawBuf,
          executable: isExecutableFile(full, stat),
          isText: text,
        });
      }
    }
  }

  recurse(baseDir, '');
}

/**
 * Collect all local managed Antigravity configs in normalized backup representation.
 */
function collectLocalManagedState(paths, syncCfg) {
  const entries = new Map();
  const envBlockers = [];

  // 1. Plugins
  if (fs.existsSync(paths.geminiPluginsDir)) {
    const pluginDirs = fs.readdirSync(paths.geminiPluginsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.isSymbolicLink())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const d of pluginDirs) {
      if (syncCfg.excludePlugins.includes(d.name)) continue;
      if (shouldExcludeName(d.name, `plugins/${d.name}`, true, syncCfg)) continue;
      walkDirToEntries(
        path.join(paths.geminiPluginsDir, d.name),
        `plugins/${d.name}`,
        syncCfg,
        paths.homeDir,
        entries,
        envBlockers,
      );
    }
  }

  // 2. Skills (~/.gemini/config/skills & ~/.agents/skills)
  walkDirToEntries(paths.geminiSkillsDir, 'skills/gemini', syncCfg, paths.homeDir, entries, envBlockers);
  walkDirToEntries(paths.agentsSkillsDir, 'skills/agents', syncCfg, paths.homeDir, entries, envBlockers);

  // 3. Rules (~/.gemini/config/rules)
  walkDirToEntries(paths.geminiRulesDir, 'rules', syncCfg, paths.homeDir, entries, envBlockers);

  // 4. hooks.json & mcp_config.json
  const singleFiles = [
    { src: paths.geminiHooksPath, rel: 'hooks/hooks.json' },
    { src: paths.geminiMcpPath, rel: 'mcp/mcp_config.json' },
  ];
  for (const item of singleFiles) {
    if (fs.existsSync(item.src) && fs.lstatSync(item.src).isFile()) {
      const stat = fs.statSync(item.src);
      const rawBuf = fs.readFileSync(item.src);
      const text = isTextBuffer(item.src, rawBuf);
      const outBuf = text ? Buffer.from(normalizeContent(rawBuf.toString('utf8'), paths.homeDir, item.rel), 'utf8') : rawBuf;
      entries.set(item.rel, {
        relPath: item.rel,
        sourcePath: item.src,
        buffer: outBuf,
        rawBuffer: rawBuf,
        executable: isExecutableFile(item.src, stat),
        isText: text,
      });
    }
  }

  // 5. Referenced ~/.local/bin scripts
  const localBinItems = discoverReferencedLocalBinFiles(paths, syncCfg);
  for (const item of localBinItems) {
    const logicalRel = `local-bin/${item.name}`;
    const outBuf = Buffer.from(normalizeContent(item.rawBuf.toString('utf8'), paths.homeDir), 'utf8');
    entries.set(logicalRel, {
      relPath: logicalRel,
      sourcePath: item.fullPath,
      buffer: outBuf,
      rawBuffer: item.rawBuf,
      executable: isExecutableFile(item.fullPath, item.stat),
      isText: true,
    });
  }

  return { entries, envBlockers, localBinNames: localBinItems.map((i) => i.name) };
}

/**
 * Collect files currently stored in <repoDir>/backup/ (excluding manifest.json)
 */
function collectRepoBackupEntries(backupDir) {
  const entries = new Map();
  if (!fs.existsSync(backupDir)) return entries;

  function recurse(currentDir, relSub) {
    const dirents = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const d of dirents) {
      const full = path.join(currentDir, d.name);
      const nextRel = relSub ? `${relSub}/${d.name}` : d.name;
      if (!relSub && d.name === 'manifest.json') continue;
      if (d.isDirectory()) {
        recurse(full, nextRel);
      } else if (d.isFile()) {
        const buf = fs.readFileSync(full);
        entries.set(nextRel, {
          relPath: nextRel,
          sourcePath: full,
          buffer: buf,
          isText: isTextBuffer(full, buf),
        });
      }
    }
  }

  recurse(backupDir, '');
  return entries;
}

function readBackupManifest(backupDir) {
  const manifestPath = path.join(backupDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Compute lockfile hashes for plugins from either a entries map or local plugins dir.
 */
function computePluginDepsFromEntries(entries) {
  const plugins = new Map();
  for (const [rel, item] of entries.entries()) {
    if (!rel.startsWith('plugins/')) continue;
    const parts = rel.split('/');
    const pluginName = parts[1];
    const fileInPlugin = parts.slice(2).join('/');
    if (!plugins.has(pluginName)) {
      plugins.set(pluginName, { name: pluginName, hasPackageJson: false, packageManager: null, lockfileHash: null });
    }
    const info = plugins.get(pluginName);
    if (fileInPlugin === 'package.json') {
      info.hasPackageJson = true;
      try {
        const pkg = JSON.parse(item.buffer.toString('utf8'));
        const hasDeps = Boolean(
          (pkg.dependencies && Object.keys(pkg.dependencies).length > 0)
          || (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0),
        );
        info.hasDependencies = hasDeps;
      } catch {
        info.hasDependencies = true;
      }
    } else if (fileInPlugin === 'pnpm-lock.yaml') {
      info.packageManager = 'pnpm';
      info.lockfileHash = sha256(item.buffer);
    } else if (fileInPlugin === 'package-lock.json' && info.packageManager !== 'pnpm') {
      info.packageManager = 'npm';
      info.lockfileHash = sha256(item.buffer);
    }
  }
  return Array.from(plugins.values()).filter((p) => p.hasPackageJson && p.hasDependencies !== false);
}

function computeLocalPluginLockHash(pluginDir) {
  for (const lockName of ['pnpm-lock.yaml', 'package-lock.json']) {
    const p = path.join(pluginDir, lockName);
    if (fs.existsSync(p)) {
      return sha256(fs.readFileSync(p));
    }
  }
  const pkgPath = path.join(pluginDir, 'package.json');
  if (fs.existsSync(pkgPath)) {
    return sha256(fs.readFileSync(pkgPath));
  }
  return null;
}

// ---------------------------------------------------------------------------
// Diff & Reporting
// ---------------------------------------------------------------------------

function computeEntriesDiff(sourceEntries, targetEntries) {
  const added = [];
  const modified = [];
  const deleted = [];

  for (const [rel, srcItem] of sourceEntries.entries()) {
    if (!targetEntries.has(rel)) {
      added.push(rel);
    } else {
      const tgtItem = targetEntries.get(rel);
      if (Buffer.compare(srcItem.buffer, tgtItem.buffer) !== 0) {
        modified.push(rel);
      }
    }
  }
  for (const rel of targetEntries.keys()) {
    if (!sourceEntries.has(rel)) {
      deleted.push(rel);
    }
  }
  added.sort();
  modified.sort();
  deleted.sort();
  return { added, modified, deleted };
}

function printDiffSummary(diff, directionLabel) {
  console.log(`\n[${directionLabel}] 变更摘要:`);
  console.log(`  + 新增 (${diff.added.length})`);
  for (const f of diff.added.slice(0, 30)) console.log(`      + ${f}`);
  if (diff.added.length > 30) console.log(`      ... 其余 ${diff.added.length - 30} 项`);

  console.log(`  ~ 修改 (${diff.modified.length})`);
  for (const f of diff.modified.slice(0, 30)) console.log(`      ~ ${f}`);
  if (diff.modified.length > 30) console.log(`      ... 其余 ${diff.modified.length - 30} 项`);

  console.log(`  - 删除 (${diff.deleted.length})`);
  for (const f of diff.deleted.slice(0, 30)) console.log(`      - ${f}`);
  if (diff.deleted.length > 30) console.log(`      ... 其余 ${diff.deleted.length - 30} 项`);
}

function printTextDiffDetails(sourceEntries, targetEntries, modifiedPaths) {
  for (const rel of modifiedPaths) {
    const s = sourceEntries.get(rel);
    const t = targetEntries.get(rel);
    if (!s.isText || !t.isText) {
      console.log(`\n--- ${rel} (二进制文件变更)`);
      continue;
    }
    const sLines = s.buffer.toString('utf8').split('\n');
    const tLines = t.buffer.toString('utf8').split('\n');
    console.log(`\n=== ${rel} ===`);
    const maxLen = Math.max(sLines.length, tLines.length);
    let shown = 0;
    for (let i = 0; i < maxLen; i += 1) {
      if (sLines[i] !== tLines[i]) {
        if (tLines[i] !== undefined) console.log(`  - L${i + 1}: ${tLines[i]}`);
        if (sLines[i] !== undefined) console.log(`  + L${i + 1}: ${sLines[i]}`);
        shown += 1;
        if (shown >= 20) {
          console.log('  ... (其余差异行已省略)');
          break;
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Local Mapping, Snapshot Backup & Mirror Apply
// ---------------------------------------------------------------------------

function mapBackupRelToLocalPath(relPath, paths) {
  if (relPath.startsWith('plugins/')) {
    return path.join(paths.geminiPluginsDir, ...relPath.slice('plugins/'.length).split('/'));
  }
  if (relPath.startsWith('skills/gemini/')) {
    return path.join(paths.geminiSkillsDir, ...relPath.slice('skills/gemini/'.length).split('/'));
  }
  if (relPath.startsWith('skills/agents/')) {
    return path.join(paths.agentsSkillsDir, ...relPath.slice('skills/agents/'.length).split('/'));
  }
  if (relPath.startsWith('rules/')) {
    return path.join(paths.geminiRulesDir, ...relPath.slice('rules/'.length).split('/'));
  }
  if (relPath === 'hooks/hooks.json') {
    return paths.geminiHooksPath;
  }
  if (relPath === 'mcp/mcp_config.json') {
    return paths.geminiMcpPath;
  }
  if (relPath.startsWith('local-bin/')) {
    return path.join(paths.localBinDir, relPath.slice('local-bin/'.length));
  }
  return null;
}

/**
 * Collect local entries INCLUDING any previously synced local-bin files (for accurate pull diff & snapshot).
 */
function collectLocalManagedStateForPull(paths, syncCfg, state) {
  const result = collectLocalManagedState(paths, syncCfg);
  for (const binName of state.syncedLocalBinFiles || []) {
    const logicalRel = `local-bin/${binName}`;
    if (result.entries.has(logicalRel)) continue;
    const full = path.join(paths.localBinDir, binName);
    if (fs.existsSync(full) && fs.lstatSync(full).isFile()) {
      const stat = fs.statSync(full);
      const rawBuf = fs.readFileSync(full);
      const text = isTextBuffer(full, rawBuf);
      const outBuf = text ? Buffer.from(normalizeContent(rawBuf.toString('utf8'), paths.homeDir), 'utf8') : rawBuf;
      result.entries.set(logicalRel, {
        relPath: logicalRel,
        sourcePath: full,
        buffer: outBuf,
        rawBuffer: rawBuf,
        executable: isExecutableFile(full, stat),
        isText: text,
      });
    }
  }
  return result;
}

function formatTimestampId(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function createLocalSnapshot(paths, syncCfg, state) {
  fs.mkdirSync(paths.backupsRoot, { recursive: true });
  let snapshotId = formatTimestampId();
  let snapshotDir = path.join(paths.backupsRoot, snapshotId);
  let suffix = 1;
  while (fs.existsSync(snapshotDir)) {
    snapshotDir = path.join(paths.backupsRoot, `${snapshotId}-${suffix}`);
    suffix += 1;
  }
  snapshotId = path.basename(snapshotDir);
  fs.mkdirSync(snapshotDir, { recursive: true });

  const localState = collectLocalManagedStateForPull(paths, syncCfg, state);
  const executableFiles = [];
  const managedLocalBinFiles = [];

  for (const [rel, item] of localState.entries.entries()) {
    const dest = path.join(snapshotDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // Store raw original local file content in snapshot for exact local restoration
    fs.writeFileSync(dest, item.rawBuffer);
    if (item.executable) executableFiles.push(rel);
    if (rel.startsWith('local-bin/')) managedLocalBinFiles.push(rel.slice('local-bin/'.length));
  }

  const meta = {
    schemaVersion: 1,
    snapshotId,
    createdAt: new Date().toISOString(),
    fileCount: localState.entries.size,
    executableFiles,
    managedLocalBinFiles: Array.from(new Set([...(state.syncedLocalBinFiles || []), ...managedLocalBinFiles])),
  };
  fs.writeFileSync(path.join(snapshotDir, 'snapshot-meta.json'), `${JSON.stringify(meta, null, 2)}\n`, 'utf8');

  // Prune older snapshots beyond MAX_BACKUPS
  const allSnapshots = fs.readdirSync(paths.backupsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();

  for (const oldId of allSnapshots.slice(MAX_BACKUPS)) {
    fs.rmSync(path.join(paths.backupsRoot, oldId), { recursive: true, force: true });
  }

  return { snapshotId, snapshotDir, fileCount: localState.entries.size };
}

function removeEmptyDirs(dir, stopDir) {
  if (!fs.existsSync(dir) || dir === stopDir) return;
  const entries = fs.readdirSync(dir);
  if (entries.length === 0) {
    fs.rmdirSync(dir);
    removeEmptyDirs(path.dirname(dir), stopDir);
  }
}

/**
 * Mirror sourceDir into destDir cleanly (preserving nothing unless specified).
 */
function syncSelfPlugin(repoPluginDir, installDir) {
  if (!fs.existsSync(repoPluginDir)) return;
  fs.mkdirSync(installDir, { recursive: true });

  const expected = new Set();
  function walkCopy(src, dst, rel) {
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const d of entries) {
      if (d.name === '.DS_Store' || d.name === 'node_modules') continue;
      const srcPath = path.join(src, d.name);
      const dstPath = path.join(dst, d.name);
      const relPath = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        fs.mkdirSync(dstPath, { recursive: true });
        walkCopy(srcPath, dstPath, relPath);
      } else if (d.isFile()) {
        expected.add(relPath);
        const buf = fs.readFileSync(srcPath);
        fs.writeFileSync(dstPath, buf);
        if (process.platform !== 'win32' && (fs.statSync(srcPath).mode & 0o111) !== 0) {
          fs.chmodSync(dstPath, 0o755);
        }
      }
    }
  }
  walkCopy(repoPluginDir, installDir, '');

  function cleanExtra(curr, rel) {
    for (const d of fs.readdirSync(curr, { withFileTypes: true })) {
      const p = path.join(curr, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) {
        cleanExtra(p, r);
        if (fs.readdirSync(p).length === 0) fs.rmdirSync(p);
      } else if (!expected.has(r)) {
        fs.unlinkSync(p);
      }
    }
  }
  cleanExtra(installDir, '');
}

/**
 * Strictly mirror a set of entries (relPath -> { buffer, isText }) onto local disk.
 * When rawRestore=true (rollback), writes buffer directly without denormalizing {{AGY_HOME}}.
 */
function applyMirrorToLocal(paths, syncCfg, state, targetEntries, executableSet, { rawRestore = false, managedLocalBinPool = [] } = {}) {
  // Snapshot existing lockfile hashes of local plugins BEFORE mirror changes
  const oldLockHashes = {};
  if (fs.existsSync(paths.geminiPluginsDir)) {
    for (const d of fs.readdirSync(paths.geminiPluginsDir, { withFileTypes: true })) {
      if (!d.isDirectory() || syncCfg.excludePlugins.includes(d.name)) continue;
      oldLockHashes[d.name] = computeLocalPluginLockHash(path.join(paths.geminiPluginsDir, d.name));
    }
  }

  // 1. Write all target entries to local destinations
  const newLocalBinFiles = new Set();
  const targetPluginNames = new Set();
  const targetByRoot = {
    skillsGemini: new Set(),
    skillsAgents: new Set(),
    rules: new Set(),
    plugins: new Map(), // pluginName -> Set(relWithinPlugin)
  };

  for (const [rel, item] of targetEntries.entries()) {
    const destPath = mapBackupRelToLocalPath(rel, paths);
    if (!destPath) continue;
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    let outBuf = item.buffer;
    if (!rawRestore && item.isText) {
      outBuf = Buffer.from(denormalizeContent(item.buffer.toString('utf8'), paths.homeDir, rel), 'utf8');
    }
    fs.writeFileSync(destPath, outBuf);
    if (process.platform !== 'win32') {
      fs.chmodSync(destPath, executableSet.has(rel) ? 0o755 : 0o644);
    }

    if (rel.startsWith('plugins/')) {
      const parts = rel.split('/');
      const pName = parts[1];
      const pRel = parts.slice(2).join('/');
      targetPluginNames.add(pName);
      if (!targetByRoot.plugins.has(pName)) targetByRoot.plugins.set(pName, new Set());
      targetByRoot.plugins.get(pName).add(pRel);
    } else if (rel.startsWith('skills/gemini/')) {
      targetByRoot.skillsGemini.add(rel.slice('skills/gemini/'.length));
    } else if (rel.startsWith('skills/agents/')) {
      targetByRoot.skillsAgents.add(rel.slice('skills/agents/'.length));
    } else if (rel.startsWith('rules/')) {
      targetByRoot.rules.add(rel.slice('rules/'.length));
    } else if (rel.startsWith('local-bin/')) {
      newLocalBinFiles.add(rel.slice('local-bin/'.length));
    }
  }

  // 2. Strict mirror deletion inside plugins (protecting agy-config-sync & unchanged node_modules)
  if (fs.existsSync(paths.geminiPluginsDir)) {
    for (const d of fs.readdirSync(paths.geminiPluginsDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      if (syncCfg.excludePlugins.includes(d.name)) continue;
      const pDir = path.join(paths.geminiPluginsDir, d.name);
      if (!targetPluginNames.has(d.name)) {
        fs.rmSync(pDir, { recursive: true, force: true });
        continue;
      }
      const newLockHash = computeLocalPluginLockHash(pDir);
      const lockUnchanged = oldLockHashes[d.name] && newLockHash && oldLockHashes[d.name] === newLockHash;
      const expectedFiles = targetByRoot.plugins.get(d.name) || new Set();

      const cleanPluginTree = (currDir, relSub) => {
        for (const child of fs.readdirSync(currDir, { withFileTypes: true })) {
          const full = path.join(currDir, child.name);
          const nextRel = relSub ? `${relSub}/${child.name}` : child.name;
          if (child.isDirectory()) {
            if (child.name === 'node_modules') {
              if (!lockUnchanged) {
                fs.rmSync(full, { recursive: true, force: true });
              }
              continue;
            }
            cleanPluginTree(full, nextRel);
            if (fs.existsSync(full) && fs.readdirSync(full).length === 0) {
              fs.rmdirSync(full);
            }
          } else if (child.isFile() || child.isSymbolicLink()) {
            if (!expectedFiles.has(nextRel)) {
              fs.unlinkSync(full);
            }
          }
        }
      };
      cleanPluginTree(pDir, '');
    }
  }

  // 3. Strict mirror deletion for skills & rules
  const cleanFlatRoot = (rootDir, expectedSet) => {
    if (!fs.existsSync(rootDir)) return;
    const walk = (curr, relSub) => {
      for (const child of fs.readdirSync(curr, { withFileTypes: true })) {
        const full = path.join(curr, child.name);
        const nextRel = relSub ? `${relSub}/${child.name}` : child.name;
        if (child.isDirectory()) {
          walk(full, nextRel);
          if (fs.existsSync(full) && fs.readdirSync(full).length === 0) fs.rmdirSync(full);
        } else if (!expectedSet.has(nextRel)) {
          fs.unlinkSync(full);
        }
      }
    };
    walk(rootDir, '');
  };
  cleanFlatRoot(paths.geminiSkillsDir, targetByRoot.skillsGemini);
  cleanFlatRoot(paths.agentsSkillsDir, targetByRoot.skillsAgents);
  cleanFlatRoot(paths.geminiRulesDir, targetByRoot.rules);

  // 4. hooks.json & mcp_config.json
  if (!targetEntries.has('hooks/hooks.json') && fs.existsSync(paths.geminiHooksPath)) {
    fs.unlinkSync(paths.geminiHooksPath);
  }
  if (!targetEntries.has('mcp/mcp_config.json') && fs.existsSync(paths.geminiMcpPath)) {
    fs.unlinkSync(paths.geminiMcpPath);
  }

  // 5. local-bin: ONLY remove files previously managed by sync-state/snapshot, never touch unrelated binaries
  const cleanupCandidates = new Set([...(state.syncedLocalBinFiles || []), ...managedLocalBinPool]);
  for (const binName of cleanupCandidates) {
    if (!newLocalBinFiles.has(binName)) {
      const targetBin = path.join(paths.localBinDir, binName);
      if (fs.existsSync(targetBin) && fs.lstatSync(targetBin).isFile()) {
        fs.unlinkSync(targetBin);
      }
    }
  }

  // Update state
  const updatedHashes = {};
  for (const pName of targetPluginNames) {
    updatedHashes[pName] = computeLocalPluginLockHash(path.join(paths.geminiPluginsDir, pName));
  }
  const nextState = {
    ...state,
    syncedLocalBinFiles: Array.from(newLocalBinFiles).sort(),
    pluginLockHashes: updatedHashes,
    lastPullAt: new Date().toISOString(),
  };
  saveJsonSecure(paths.statePath, nextState);
  return nextState;
}

function installPluginDependenciesIfNeeded(paths, pluginDeps) {
  if (!Array.isArray(pluginDeps) || pluginDeps.length === 0) return;
  for (const dep of pluginDeps) {
    const pluginDir = path.join(paths.geminiPluginsDir, dep.name);
    if (!fs.existsSync(path.join(pluginDir, 'package.json'))) continue;
    const nodeModulesDir = path.join(pluginDir, 'node_modules');
    if (fs.existsSync(nodeModulesDir)) continue;

    console.log(`\n正在为插件 ${dep.name} 安装依赖...`);
    const hasPnpmLock = fs.existsSync(path.join(pluginDir, 'pnpm-lock.yaml'));
    let installed = false;
    if (hasPnpmLock) {
      const checkPnpm = spawnSync('pnpm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
      if (checkPnpm.status === 0) {
        let res = spawnSync('pnpm', ['install', '--frozen-lockfile'], { cwd: pluginDir, stdio: 'inherit', shell: process.platform === 'win32' });
        if (res.status !== 0) {
          res = spawnSync('pnpm', ['install'], { cwd: pluginDir, stdio: 'inherit', shell: process.platform === 'win32' });
        }
        installed = res.status === 0;
      }
    }
    if (!installed) {
      const res = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: pluginDir, stdio: 'inherit', shell: process.platform === 'win32' });
      if (res.status !== 0) {
        console.warn(`警告: 插件 ${dep.name} 依赖安装失败，请稍后手动进入 ${pluginDir} 安装。`);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Command Handlers
// ---------------------------------------------------------------------------

async function cmdVerifyAuth(flags) {
  const repoUrl = flags.repo || await askPrompt('请输入 GitHub 私有仓库 HTTPS 地址 (例如 https://github.com/user/antigravity-config-sync.git)');
  if (!repoUrl) throw new Error('仓库地址不能为空');
  const username = flags.user || await askPrompt('请输入 GitHub 账号 (用户名)');
  if (!username) throw new Error('GitHub 账号不能为空');
  const password = await askPrompt('请输入 GitHub 密码 (Personal Access Token / PAT，输入不回显)', { hidden: true });
  if (!password) throw new Error('密码 (PAT) 不能为空');

  console.log('正在校验 GitHub 私有仓库访问权限...');
  verifyRepoCredentials(repoUrl, username, password);
  const saved = saveCredentialToSystemHelper(repoUrl, username, password);
  console.log(saved
    ? '校验通过！GitHub 凭据已安全存入系统凭据库（钥匙串 / 凭据管理器）。'
    : '校验通过！（未检测到系统凭据助手或非 HTTP 协议，未写入凭据缓存）');
}

async function cmdInit(flags) {
  const paths = getPaths(flags['repo-dir']);
  const repoUrl = flags.repo || paths.storedConfig.repoUrl || await askPrompt('请输入 GitHub 私有仓库 HTTPS 地址');
  const gitEmail = flags.email || paths.storedConfig.gitEmail || DEFAULT_EMAIL;
  const gitUser = flags.user || paths.storedConfig.gitUser || '';
  const skipAuth = Boolean(flags['skip-auth']);

  if (!skipAuth) {
    if (!repoUrl) throw new Error('缺少 --repo 参数');
    const authUser = gitUser || await askPrompt('请输入 GitHub 账号 (用户名)');
    const authPass = await askPrompt('请输入 GitHub 密码 (Personal Access Token / PAT，输入不回显)', { hidden: true });
    if (!authUser || !authPass) throw new Error('账号与 PAT 密码不能为空');
    console.log('正在校验 GitHub 私有仓库访问权限...');
    verifyRepoCredentials(repoUrl, authUser, authPass);
    saveCredentialToSystemHelper(repoUrl, authUser, authPass);
  }

  fs.mkdirSync(paths.repoDir, { recursive: true });
  if (!fs.existsSync(path.join(paths.repoDir, '.git'))) {
    runGit(['init', '-b', 'main'], { cwd: paths.repoDir });
  }
  runGit(['config', 'user.email', gitEmail], { cwd: paths.repoDir });
  if (repoUrl) {
    const existingRemote = getRepoRemoteUrl(paths.repoDir);
    if (existingRemote) {
      runGit(['remote', 'set-url', 'origin', repoUrl], { cwd: paths.repoDir });
    } else {
      runGit(['remote', 'add', 'origin', repoUrl], { cwd: paths.repoDir });
    }
  }

  saveJsonSecure(paths.configPath, {
    repoDir: paths.repoDir,
    repoUrl: repoUrl || '',
    gitEmail,
    gitUser,
    updatedAt: new Date().toISOString(),
  });

  console.log(`初始化完成：
  仓库目录: ${paths.repoDir}
  远端地址: ${repoUrl || '(暂未绑定远端)'}
  Git 邮箱: ${gitEmail}
  配置文件: ${paths.configPath}`);
}

function cmdStatusOrDiff(flags, showDiffContent) {
  const paths = getPaths(flags['repo-dir']);
  const syncCfg = loadSyncConfig(paths.syncConfigPath);
  const state = loadState(paths.statePath);
  const localState = collectLocalManagedState(paths, syncCfg);
  const backupEntries = collectRepoBackupEntries(paths.backupDir);
  const manifest = readBackupManifest(paths.backupDir);

  const remoteUrl = getRepoRemoteUrl(paths.repoDir) || paths.storedConfig.repoUrl || '(未绑定远端仓库)';
  console.log(`Antigravity 配置同步状态:`);
  console.log(`  本地同步仓: ${paths.repoDir}`);
  console.log(`  远端仓库:   ${remoteUrl}`);
  console.log(`  本机托管文件数: ${localState.entries.size}`);
  console.log(`  本地关联脚本 (~/.local/bin): ${localState.localBinNames.length > 0 ? localState.localBinNames.join(', ') : '(无)'}`);
  console.log(`  仓库备份文件数: ${backupEntries.size}${manifest?.updatedAt ? ` (上次更新: ${manifest.updatedAt} @ ${manifest.sourceHost})` : ''}`);

  if (localState.envBlockers.length > 0) {
    console.log('\n[警告] 发现敏感 .env 文件（push 将被阻断）:');
    for (const f of localState.envBlockers) console.log(`  ! ${f}`);
  }

  const pushDiff = computeEntriesDiff(localState.entries, backupEntries);
  printDiffSummary(pushDiff, '本地 -> 仓库 (push 预览)');

  // Also show pull preview if backup exists
  if (backupEntries.size > 0) {
    const localForPull = collectLocalManagedStateForPull(paths, syncCfg, state);
    const pullDiff = computeEntriesDiff(backupEntries, localForPull.entries);
    printDiffSummary(pullDiff, '仓库 -> 本地 (pull 预览)');
  }

  if (showDiffContent && pushDiff.modified.length > 0) {
    printTextDiffDetails(localState.entries, backupEntries, pushDiff.modified);
  }
}

async function cmdPush(flags) {
  const paths = getPaths(flags['repo-dir']);
  const syncCfg = loadSyncConfig(paths.syncConfigPath);
  const state = loadState(paths.statePath);
  const localState = collectLocalManagedState(paths, syncCfg);

  // 1. Secret & .env check
  if (localState.envBlockers.length > 0) {
    throw new Error(`发现敏感环境文件，已阻断上传:\n${localState.envBlockers.map((p) => `  - ${p}`).join('\n')}`);
  }
  const secretHits = [];
  const allowSet = new Set(syncCfg.secretScanAllowPaths || []);
  for (const [rel, item] of localState.entries.entries()) {
    if (allowSet.has(rel)) continue;
    const hits = scanBufferForSecrets(rel, item.rawBuffer);
    if (hits.length > 0) {
      secretHits.push({ rel, sourcePath: item.sourcePath, hits });
    }
  }
  if (secretHits.length > 0) {
    const msg = secretHits.map((h) => `  - ${h.sourcePath} (${h.hits.join(', ')})`).join('\n');
    throw new Error(`敏感信息防泄漏扫描命中以下文件，已阻断上传:\n${msg}\n请移除密钥或将对应文件/插件加入 sync-config.json 排除列表。`);
  }

  // 2. Compare with repo backup
  const backupEntries = collectRepoBackupEntries(paths.backupDir);
  const diff = computeEntriesDiff(localState.entries, backupEntries);
  printDiffSummary(diff, 'push 上传预览（本地严格镜像覆盖仓库 backup/）');

  if (flags['dry-run']) {
    console.log('\n[--dry-run] 仅预览，未写入仓库或推送。');
    return;
  }

  const ok = await confirmAction('确认将以上变更镜像写入同步仓库并提交？', Boolean(flags.yes));
  if (!ok) {
    console.log('已取消上传。');
    return;
  }

  // 3. Mirror write to <repoDir>/backup/
  fs.mkdirSync(paths.backupDir, { recursive: true });
  for (const [rel, item] of localState.entries.entries()) {
    const dest = path.join(paths.backupDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, item.buffer);
  }
  // Delete files in backup/ that no longer exist locally
  for (const rel of diff.deleted) {
    const target = path.join(paths.backupDir, ...rel.split('/'));
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
      removeEmptyDirs(path.dirname(target), paths.backupDir);
    }
  }

  const executableFiles = [];
  for (const [rel, item] of localState.entries.entries()) {
    if (item.executable) executableFiles.push(rel);
  }
  const manifest = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    sourceHost: os.hostname(),
    sourcePlatform: process.platform,
    fileCount: localState.entries.size,
    executableFiles: executableFiles.sort(),
    localBinFiles: localState.localBinNames,
    pluginDeps: computePluginDepsFromEntries(localState.entries),
  };
  fs.writeFileSync(path.join(paths.backupDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  saveJsonSecure(paths.statePath, {
    ...state,
    lastPushAt: manifest.updatedAt,
  });

  // 4. Git commit & optional push
  if (!fs.existsSync(path.join(paths.repoDir, '.git'))) {
    runGit(['init', '-b', 'main'], { cwd: paths.repoDir });
  }
  const emailRes = runGit(['config', 'user.email'], { cwd: paths.repoDir, allowFailure: true });
  if (emailRes.status !== 0 || !emailRes.stdout.trim()) {
    runGit(['config', 'user.email', paths.storedConfig.gitEmail || DEFAULT_EMAIL], { cwd: paths.repoDir });
  }

  runGit(['add', '-A'], { cwd: paths.repoDir });
  const statusRes = runGit(['status', '--porcelain'], { cwd: paths.repoDir });
  if (statusRes.stdout.trim()) {
    const commitMsg = flags.message || `chore(sync): backup config from ${os.hostname()} (${manifest.updatedAt})`;
    runGit(['commit', '-m', commitMsg], { cwd: paths.repoDir });
    console.log(`已提交到本地 Git 仓库: ${commitMsg}`);
  } else {
    console.log('仓库内容无新变更，无需创建新的 Git 提交。');
  }

  const remoteUrl = getRepoRemoteUrl(paths.repoDir);
  if (!flags['no-git-push']) {
    if (!remoteUrl) {
      console.log('提示: 当前本地仓库尚未配置 remote origin，跳过 git push（可使用 --no-git-push 或先执行 init 绑定远端）。');
    } else {
      console.log(`正在推送到远端 (${remoteUrl})...`);
      runGit(['push', '-u', 'origin', 'main'], { cwd: paths.repoDir });
      console.log('推送到 GitHub 成功！');
    }
  } else {
    console.log('[--no-git-push] 已跳过推送远端。');
  }
}

async function cmdPull(flags) {
  const paths = getPaths(flags['repo-dir']);
  const syncCfg = loadSyncConfig(paths.syncConfigPath);
  const state = loadState(paths.statePath);

  const remoteUrl = getRepoRemoteUrl(paths.repoDir);
  if (!flags['no-git-pull'] && remoteUrl) {
    console.log(`正在从远端拉取更新 (${remoteUrl})...`);
    runGit(['pull', '--ff-only'], { cwd: paths.repoDir });
  }

  const backupEntries = collectRepoBackupEntries(paths.backupDir);
  if (backupEntries.size === 0) {
    throw new Error(`仓库备份目录为空 (${paths.backupDir})，请先在另一台电脑执行 push。`);
  }

  const manifest = readBackupManifest(paths.backupDir) || {};
  const localForPull = collectLocalManagedStateForPull(paths, syncCfg, state);
  const diff = computeEntriesDiff(backupEntries, localForPull.entries);
  printDiffSummary(diff, 'pull 下载预览（云端严格镜像覆盖本地，覆盖前自动快照备份）');

  if (flags['dry-run']) {
    console.log('\n[--dry-run] 仅预览，未修改本机配置。');
    return;
  }

  const ok = await confirmAction('确认先备份本机当前配置，再使用云端配置严格镜像覆盖本地？', Boolean(flags.yes));
  if (!ok) {
    console.log('已取消下载。');
    return;
  }

  // 1. Mandatory local snapshot backup before overwriting
  const snap = createLocalSnapshot(paths, syncCfg, state);
  console.log(`已创建本机回滚快照: ${snap.snapshotId} (${snap.fileCount} 个文件) -> ${snap.snapshotDir}`);

  // 2. Self-update agy-config-sync plugin from <repoDir>/plugin/
  syncSelfPlugin(paths.repoPluginDir, paths.pluginInstallDir);

  // 3. Apply strict mirror to local directories
  const executableSet = new Set(manifest.executableFiles || []);
  applyMirrorToLocal(paths, syncCfg, state, backupEntries, executableSet, {
    rawRestore: false,
    managedLocalBinPool: manifest.localBinFiles || [],
  });

  // 4. Auto install dependencies for plugins if needed
  if (!flags['skip-deps']) {
    installPluginDependenciesIfNeeded(paths, manifest.pluginDeps || []);
  }

  // 5. Cross-platform plugin adaptation (setup scripts + Windows MCP entry)
  if (!flags['skip-adapt']) {
    adaptPluginsForCurrentPlatform(paths, syncCfg, manifest);
  }

  console.log('\n配置下载并应用完成！可运行 doctor 检查当前环境与插件状态，或在 Antigravity 中检查插件启用状态。');
}

function adaptPluginsForCurrentPlatform(paths, syncCfg, manifest) {
  // (a) Run platform-native install scripts for declared postPullSetupPlugins
  const postPlugins = syncCfg.postPullSetupPlugins || [];
  const crossPlatform = Boolean(manifest.sourcePlatform && manifest.sourcePlatform !== process.platform);

  for (const pluginName of postPlugins) {
    const pluginDir = path.join(paths.geminiPluginsDir, pluginName);
    if (!fs.existsSync(pluginDir)) continue;
    const missingMarker = !fs.existsSync(path.join(pluginDir, '.agy-install.json'));
    if (!crossPlatform && !missingMarker) continue;

    if (process.platform === 'win32') {
      const ps1 = path.join(pluginDir, 'install.ps1');
      if (fs.existsSync(ps1)) {
        console.log(`\n正在为插件 ${pluginName} 执行 Windows 跨平台适配 (install.ps1)...`);
        const res = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1], {
          cwd: pluginDir,
          stdio: 'inherit',
          timeout: 30000,
          env: { ...process.env, HOME: paths.homeDir, USERPROFILE: paths.homeDir },
        });
        if (res.status !== 0) {
          console.warn(`警告: ${pluginName}/install.ps1 执行返回非零状态 (${res.status})，请稍后手动检查或运行 doctor。`);
        }
      }
    } else {
      const shScript = path.join(pluginDir, 'install.sh');
      if (fs.existsSync(shScript)) {
        console.log(`\n正在为插件 ${pluginName} 执行跨平台适配 (install.sh)...`);
        const res = spawnSync('sh', [shScript], {
          cwd: pluginDir,
          stdio: 'inherit',
          timeout: 30000,
          env: { ...process.env, HOME: paths.homeDir },
        });
        if (res.status !== 0) {
          console.warn(`警告: ${pluginName}/install.sh 执行返回非零状态 (${res.status})，请稍后手动检查或运行 doctor。`);
        }
      }
    }
  }

  // (b) On Windows, adapt bash+start-server.sh MCP servers that ship dist/server/index.js to direct node
  if (process.platform === 'win32' && fs.existsSync(paths.geminiPluginsDir)) {
    for (const d of fs.readdirSync(paths.geminiPluginsDir, { withFileTypes: true })) {
      if (!d.isDirectory() || syncCfg.excludePlugins.includes(d.name)) continue;
      const pluginDir = path.join(paths.geminiPluginsDir, d.name);
      const mcpPath = path.join(pluginDir, 'mcp_config.json');
      const distServerPath = path.join(pluginDir, 'dist', 'server', 'index.js');
      if (!fs.existsSync(mcpPath) || !fs.existsSync(distServerPath)) continue;
      try {
        const mcpJson = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
        const servers = mcpJson.mcpServers || {};
        let changed = false;
        for (const srv of Object.values(servers)) {
          if (
            srv && typeof srv === 'object'
            && srv.command === 'bash'
            && Array.isArray(srv.args)
            && srv.args[0]
            && String(srv.args[0]).includes('start-server.sh')
          ) {
            srv.command = 'node';
            srv.args[0] = '${PLUGIN_ROOT}/dist/server/index.js';
            changed = true;
          }
        }
        if (changed) {
          fs.writeFileSync(mcpPath, `${JSON.stringify(mcpJson, null, 2)}\n`, 'utf8');
          console.log(`已为 Windows 自动适配插件 ${d.name} 的 MCP 启动入口为 node dist/server/index.js。`);
        }
      } catch (err) {
        console.warn(`警告: 适配 ${d.name}/mcp_config.json 失败: ${err.message}`);
      }
    }
  }
}

function cmdExists(cmd) {
  const res = spawnSync(cmd, ['--version'], { encoding: 'utf8', shell: process.platform === 'win32' });
  return res.status === 0 ? (res.stdout || res.stderr || '').trim().split(/\r?\n/)[0] : null;
}

function checkCrossPlatformHooksPaths(hooksPath, label, warnings) {
  if (!fs.existsSync(hooksPath)) return;
  try {
    const content = fs.readFileSync(hooksPath, 'utf8');
    if (process.platform === 'win32') {
      if (/\/Applications\/|\/Users\/|\/home\//.test(content)) {
        warnings.push(`${label} 中包含 macOS/Linux 路径，建议检查或重新执行插件适配`);
      }
    } else if (/[A-Za-z]:\\\\|[A-Za-z]:\//.test(content)) {
      warnings.push(`${label} 中包含 Windows 盘符路径，建议检查或重新执行插件适配`);
    }
  } catch {
    // ignore read errors
  }
}

function cmdDoctor(flags) {
  const paths = getPaths(flags['repo-dir']);
  const syncCfg = loadSyncConfig(paths.syncConfigPath);
  const warnings = [];

  console.log('Antigravity 跨平台环境与插件体检 (doctor)');
  console.log('==========================================');
  console.log(`系统平台: ${process.platform} (${os.arch()})`);
  console.log(`用户主目录: ${paths.homeDir}`);

  const gitVer = cmdExists('git');
  const nodeVer = process.version;
  const pnpmVer = cmdExists('pnpm');
  const npmVer = cmdExists('npm');
  const pyCmd = detectPythonCommand();
  const pyVer = cmdExists(pyCmd.split(' ')[0]);

  console.log(`\n[运行环境]`);
  console.log(`  git:    ${gitVer || '未安装 (必需)'}`);
  console.log(`  node:   ${nodeVer}`);
  console.log(`  pnpm:   ${pnpmVer || '未安装 (可选，缺省时自动回退 npm)'}`);
  console.log(`  npm:    ${npmVer || '未安装'}`);
  console.log(`  python: ${pyVer ? `${pyCmd} (${pyVer})` : '未检测到 Python 3'}`);

  if (!gitVer) warnings.push('未检测到 git');
  const [nMaj, nMin] = process.versions.node.split('.').map(Number);
  if (nMaj < 22 || (nMaj === 22 && nMin < 13)) {
    warnings.push(`当前系统 Node 为 ${nodeVer}；若使用 agy-powertools，需要 Node >= 22.13 或依赖 Antigravity 内置 agy-node`);
  }

  const remoteUrl = getRepoRemoteUrl(paths.repoDir) || paths.storedConfig.repoUrl || '(未绑定远端)';
  console.log(`\n[同步仓库]`);
  console.log(`  本地路径: ${paths.repoDir} (${fs.existsSync(paths.repoDir) ? '存在' : '不存在'})`);
  console.log(`  远端地址: ${remoteUrl}`);
  console.log(`  Git 邮箱: ${paths.storedConfig.gitEmail || DEFAULT_EMAIL}`);

  console.log(`\n[已安装插件检查]`);
  if (!fs.existsSync(paths.geminiPluginsDir)) {
    console.log('  (暂无已安装插件)');
  } else {
    const dirs = fs.readdirSync(paths.geminiPluginsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const d of dirs) {
      const pDir = path.join(paths.geminiPluginsDir, d.name);
      const issues = [];
      const manifestPath = path.join(pDir, 'plugin.json');
      if (!fs.existsSync(manifestPath)) {
        issues.push('缺少 plugin.json');
      } else {
        try {
          JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        } catch {
          issues.push('plugin.json 格式非法');
        }
      }

      const pkgPath = path.join(pDir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        try {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
          const needsDeps = Boolean(
            (pkg.dependencies && Object.keys(pkg.dependencies).length > 0)
            || (pkg.devDependencies && Object.keys(pkg.devDependencies).length > 0),
          );
          if (needsDeps && !fs.existsSync(path.join(pDir, 'node_modules'))) {
            issues.push('缺少 node_modules 依赖');
          }
        } catch {
          issues.push('package.json 格式非法');
        }
      }

      const mcpPath = path.join(pDir, 'mcp_config.json');
      if (fs.existsSync(mcpPath)) {
        try {
          const mcp = JSON.parse(fs.readFileSync(mcpPath, 'utf8'));
          for (const [srvName, srv] of Object.entries(mcp.mcpServers || {})) {
            if (srv?.command && process.platform === 'win32' && srv.command === 'bash') {
              issues.push(`MCP "${srvName}" 使用 bash（Windows 需 Git Bash 或改为 node）`);
            }
          }
        } catch {
          issues.push('mcp_config.json 格式非法');
        }
      }

      checkCrossPlatformHooksPaths(path.join(pDir, 'hooks.json'), `插件 ${d.name} hooks.json`, warnings);

      const syncTag = syncCfg.excludePlugins.includes(d.name) ? '[插件自身]' : '[已同步]';
      if (issues.length === 0) {
        console.log(`  - ${d.name} ${syncTag}: 就绪`);
      } else {
        console.log(`  - ${d.name} ${syncTag}: 异常 (${issues.join('; ')})`);
        warnings.push(`${d.name}: ${issues.join('; ')}`);
      }
    }
  }

  checkCrossPlatformHooksPaths(paths.geminiHooksPath, '全局 hooks.json', warnings);

  console.log('\n[体检结论]');
  if (warnings.length === 0) {
    console.log('  全部检查通过，当前电脑的同步环境与所有插件状态健康！');
  } else {
    console.log(`  发现 ${warnings.length} 条提示/警告:`);
    for (const w of warnings) console.log(`  ! ${w}`);
  }
}

function cmdBackups(flags) {
  const paths = getPaths(flags['repo-dir']);
  if (!fs.existsSync(paths.backupsRoot)) {
    console.log('当前暂无本机回滚快照。');
    return;
  }
  const dirs = fs.readdirSync(paths.backupsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();

  if (dirs.length === 0) {
    console.log('当前暂无本机回滚快照。');
    return;
  }
  console.log('可用本机回滚快照（按时间倒序）:');
  for (const id of dirs) {
    const metaPath = path.join(paths.backupsRoot, id, 'snapshot-meta.json');
    let info = '';
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        info = ` | 创建于 ${meta.createdAt} | ${meta.fileCount} 个文件`;
      } catch {
        info = '';
      }
    }
    console.log(`  - ${id}${info}`);
  }
}

async function cmdRollback(flags, positionals) {
  const paths = getPaths(flags['repo-dir']);
  const syncCfg = loadSyncConfig(paths.syncConfigPath);
  const state = loadState(paths.statePath);

  if (!fs.existsSync(paths.backupsRoot)) {
    throw new Error('没有可用的回滚快照目录。');
  }
  const dirs = fs.readdirSync(paths.backupsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort()
    .reverse();

  if (dirs.length === 0) {
    throw new Error('当前没有任何可回滚的本机快照。');
  }

  const targetId = positionals[0] || dirs[0];
  const snapshotDir = path.join(paths.backupsRoot, targetId);
  if (!fs.existsSync(snapshotDir)) {
    throw new Error(`找不到指定快照: ${targetId}`);
  }

  const metaPath = path.join(snapshotDir, 'snapshot-meta.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { executableFiles: [], managedLocalBinFiles: [] };

  const snapEntries = new Map();
  const walkSnap = (curr, relSub) => {
    for (const d of fs.readdirSync(curr, { withFileTypes: true })) {
      const full = path.join(curr, d.name);
      const nextRel = relSub ? `${relSub}/${d.name}` : d.name;
      if (!relSub && d.name === 'snapshot-meta.json') continue;
      if (d.isDirectory()) {
        walkSnap(full, nextRel);
      } else if (d.isFile()) {
        const buf = fs.readFileSync(full);
        snapEntries.set(nextRel, {
          relPath: nextRel,
          sourcePath: full,
          buffer: buf,
          isText: isTextBuffer(full, buf),
        });
      }
    }
  };
  walkSnap(snapshotDir, '');

  const ok = await confirmAction(`确认从快照 ${targetId} (${snapEntries.size} 个文件) 回滚本机配置？`, Boolean(flags.yes));
  if (!ok) {
    console.log('已取消回滚。');
    return;
  }

  const executableSet = new Set(meta.executableFiles || []);
  applyMirrorToLocal(paths, syncCfg, state, snapEntries, executableSet, {
    rawRestore: true,
    managedLocalBinPool: meta.managedLocalBinFiles || [],
  });
  console.log(`已成功回滚至快照 ${targetId}。`);
}

function printHelp() {
  console.log(`Antigravity 配置同步工具 (agy-config-sync)

用法:
  node sync.mjs <command> [options]

命令:
  init [--repo <url>] [--repo-dir <dir>] [--email <email>] [--skip-auth]
      绑定 GitHub 私有仓库并初始化本地同步环境（校验账号与 PAT 后写入系统凭据库）
  verify-auth --repo <url> [--user <username>]
      仅交互校验 GitHub 账号与 PAT 密码并存入系统凭据库
  status [--repo-dir <dir>]
      查看同步配置与本地/云端变更摘要
  diff [--content] [--repo-dir <dir>]
      查看详细变更文件列表（加 --content 显示文本行差异）
  push [--dry-run] [--yes] [--no-git-push] [--message "..."] [--repo-dir <dir>]
      扫描敏感信息后，将本机配置严格镜像写入仓库 backup/ 并推送到 GitHub
  pull [--dry-run] [--yes] [--no-git-pull] [--skip-deps] [--skip-adapt] [--repo-dir <dir>]
      从 GitHub 拉取配置，先创建本地回滚快照，再严格镜像恢复到本地并自动适配当前系统
  backups [--repo-dir <dir>]
      列出所有本地自动备份快照
  rollback [snapshot-id] [--yes] [--repo-dir <dir>]
      回滚到指定（或最新）本地快照
  doctor [--repo-dir <dir>]
      检查当前电脑运行环境、同步仓库及已安装插件的跨平台就绪状态
`);
}

async function main() {
  const { cmd, flags, positionals } = parseArgs(process.argv);
  if (flags.help || cmd === 'help') {
    printHelp();
    return;
  }

  switch (cmd) {
    case 'verify-auth':
      await cmdVerifyAuth(flags);
      break;
    case 'init':
      await cmdInit(flags);
      break;
    case 'status':
      cmdStatusOrDiff(flags, false);
      break;
    case 'diff':
      cmdStatusOrDiff(flags, Boolean(flags.content));
      break;
    case 'push':
      await cmdPush(flags);
      break;
    case 'pull':
      await cmdPull(flags);
      break;
    case 'backups':
      cmdBackups(flags);
      break;
    case 'rollback':
      await cmdRollback(flags, positionals);
      break;
    case 'doctor':
      cmdDoctor(flags);
      break;
    default:
      console.error(`未知命令: ${cmd}`);
      printHelp();
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`\n[错误] ${err.message}`);
  process.exitCode = 1;
});
