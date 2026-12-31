import crypto from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connectInspector } from './inspector.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PW_CORE_PATH || 'playwright-core')

export const IS_LINUX = process.platform === 'linux'
export const IS_MAC = process.platform === 'darwin'
export const IS_WIN = process.platform === 'win32'

export const WORK_DIR = path.resolve(process.env.CHECK_WORK_DIR || (IS_WIN ? 'C:\\work\\orca-check' : '/tmp/orca-check'))
export const BIN_DIR = path.resolve(process.env.CHECK_BIN_DIR || path.join(WORK_DIR, 'bin'))
export const OUT_DIR = path.resolve(process.env.CHECK_OUT_DIR || path.join(WORK_DIR, 'results'))
export const HARNESS_DIR = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
export const ELECTRON_BIN = path.resolve(process.env.CHECK_ELECTRON_BIN || '')
export const ASAR_PATH = path.resolve(process.env.CHECK_ASAR_PATH || '')
export const TERM_HOST_BIN = process.env.CHECK_TERM_HOST_BIN || ''
export const TERM_HOST_SHA = process.env.CHECK_TERM_HOST_SHA || ''
export const KEYCHAIN_PATH = process.env.CHECK_MAC_KEYCHAIN || ''
export const BUILD_LABEL = process.env.CHECK_BUILD_LABEL || 'hourly'
export const CRED_TOOL = path.join(BIN_DIR, 'cred-tool.exe')
export const NOTEPAD_CTL = path.join(BIN_DIR, 'win-notepad-ctl.exe')

fs.mkdirSync(OUT_DIR, { recursive: true })
const driverLogPath = path.join(OUT_DIR, 'driver.log')

export function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`
  console.log(line)
  try {
    fs.appendFileSync(driverLogPath, `${line}\n`)
  } catch {}
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

export function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

export async function freePort() {
  return await new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      srv.close(() => resolve(addr.port))
    })
  })
}

export function readJsonl(filePath) {
  if (!fs.existsSync(filePath)) return []
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l)
      } catch {
        return { raw: l }
      }
    })
}

export function makeJwt(sub, email) {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64u({ alg: 'RS256', typ: 'JWT' })}.${b64u({
    iss: 'https://accounts.google.com',
    sub,
    email,
    aud: 'synthetic-client',
    exp: 4102444800
  })}.synthetic_sig`
}

export function makeCodexJwt(email, sub, provId) {
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const now = Math.floor(Date.now() / 1000)
  return `${b64u({ alg: 'none', typ: 'JWT' })}.${b64u({
    email,
    email_verified: true,
    sub,
    iat: now - 60,
    exp: now + 86400 * 30,
    'https://api.openai.com/auth': {
      chatgpt_account_id: provId,
      chatgpt_plan_type: 'plus',
      chatgpt_user_id: sub,
      user_id: sub
    },
    'https://api.openai.com/profile': { email, email_verified: true }
  })}.sig`
}

export function makeAgyTokenObj(tag, sub, gen = 1) {
  const email = `${tag}@example.invalid`
  return {
    auth_method: 'consumer',
    unified: false,
    email,
    token: {
      access_token: `at-acct-${tag}-g${gen}`,
      refresh_token: `rt-acct-${tag}-g${gen}`,
      token_type: 'Bearer',
      expiry: '2035-01-01T00:00:00Z'
    },
    id_token: makeJwt(sub, email)
  }
}

export function clearMacKeychainItems(extraServices = []) {
  if (!IS_MAC) return
  for (const acct of ['antigravity', 'antigravity-unified']) {
    const args = ['delete-generic-password', '-s', 'gemini', '-a', acct]
    if (KEYCHAIN_PATH) args.push(KEYCHAIN_PATH)
    spawnSync('/usr/bin/security', args, { stdio: 'ignore', timeout: 5000 })
  }
  for (const svc of extraServices) {
    const args = ['delete-generic-password', '-s', svc]
    if (KEYCHAIN_PATH) args.push(KEYCHAIN_PATH)
    spawnSync('/usr/bin/security', args, { stdio: 'ignore', timeout: 5000 })
  }
}

export function claudeKeychainService(configDir) {
  const suffix = crypto.createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)
  return `Claude Code-credentials-${suffix}`
}

export function writeClaudeKeychain(configDir, credsJson) {
  if (!IS_MAC) return null
  const service = claudeKeychainService(configDir)
  const account = process.env.USER || 'runner'
  const kc = KEYCHAIN_PATH ? ` "${KEYCHAIN_PATH}"` : ''
  const hex = Buffer.from(credsJson, 'utf8').toString('hex')
  const input = `add-generic-password -U -s "${service}" -a "${account}" -X ${hex}${kc}\n`
  spawnSync('/usr/bin/security', ['-i'], { input, encoding: 'utf8', timeout: 5000 })
  return service
}

export function clearWinCredMan() {
  if (!IS_WIN || !fs.existsSync(CRED_TOOL)) return { os: 'win32', clean: true }
  spawnSync(CRED_TOOL, ['delete', 'gemini:antigravity'], { stdio: 'ignore', timeout: 5000 })
  spawnSync(CRED_TOOL, ['delete', 'gemini:antigravity-unified'], { stdio: 'ignore', timeout: 5000 })
  const r = spawnSync(CRED_TOOL, ['check'], { encoding: 'utf8', timeout: 5000 })
  const txt = (r.stdout || '').trim()
  return { os: 'win32', clean: txt === 'antigravity=ABSENT antigravity-unified=ABSENT', status: txt }
}

export function isPidAlive(pid) {
  if (!pid || !Number.isFinite(Number(pid))) return false
  try {
    process.kill(Number(pid), 0)
    return true
  } catch {
    return false
  }
}

export function initGitRepo(repoDir) {
  fs.mkdirSync(repoDir, { recursive: true })
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: IS_WIN ? 'NUL' : '/dev/null',
    GIT_CONFIG_SYSTEM: IS_WIN ? 'NUL' : '/dev/null'
  }
  const runGit = (args) =>
    execFileSync('git', args, { cwd: repoDir, env: gitEnv, stdio: 'pipe', timeout: 15_000 })
  runGit(['init', '-b', 'main'])
  runGit(['config', 'user.email', 'qa@example.invalid'])
  runGit(['config', 'user.name', 'QA User'])
  fs.writeFileSync(path.join(repoDir, 'README.md'), '# test repo\n', 'utf8')
  runGit(['add', 'README.md'])
  runGit(['commit', '-m', 'init'])
}

export function addGitWorktree(mainRepoDir, wtDir, branchName) {
  const gitEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: IS_WIN ? 'NUL' : '/dev/null',
    GIT_CONFIG_SYSTEM: IS_WIN ? 'NUL' : '/dev/null'
  }
  execFileSync('git', ['worktree', 'add', '-b', branchName, wtDir], {
    cwd: mainRepoDir,
    env: gitEnv,
    stdio: 'pipe',
    timeout: 15_000
  })
}

export function createOpenCodeDb(dbPath, apiKeyToken) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true })
  const { DatabaseSync } = require('node:sqlite')
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS credential (
        integration_id TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    const stmt = db.prepare('INSERT OR REPLACE INTO credential (integration_id, value) VALUES (?, ?)')
    stmt.run('openai', JSON.stringify({ type: 'api', key: apiKeyToken }))
  } finally {
    db.close()
  }
}

export function installIsolatedShellProfile(homeDir, modeFilePath) {
  const binPosix = BIN_DIR.replaceAll('\\', '/')
  if (IS_LINUX) {
    const script = [
      `export PATH="${binPosix}:$PATH"`,
      `_fnm_tag="init"`,
      `_ssh_tag="init"`,
      `_extra_path=""`,
      `if [ -f "${modeFilePath}" ]; then`,
      `  _mode="$(cat "${modeFilePath}")"`,
      `  case "$_mode" in`,
      `    fnm:*)`,
      `      _fnm_tag="\${_mode#fnm:}"`,
      `      _ssh_tag="\${_mode#fnm:}"`,
      `      ;;`,
      `    path:*)`,
      `      _extra_path="${homeDir}/extra-bin-\${_mode#path:}"`,
      `      ;;`,
      `  esac`,
      `fi`,
      `export FNM_MULTISHELL_PATH="${homeDir}/fnm_multishells/$_fnm_tag"`,
      `export PATH="$FNM_MULTISHELL_PATH/bin:$PATH"`,
      `export SSH_AUTH_SOCK="/tmp/ssh-agent-$_ssh_tag.sock"`,
      `export SSH_AGENT_PID="$_ssh_tag"`,
      `if [ -n "$_extra_path" ]; then export PATH="$PATH:$_extra_path"; fi`,
      ''
    ].join('\n')
    fs.writeFileSync(path.join(homeDir, '.bash_profile'), script, 'utf8')
    fs.writeFileSync(path.join(homeDir, '.bashrc'), script, 'utf8')
    fs.writeFileSync(path.join(homeDir, '.profile'), script, 'utf8')
  } else if (IS_MAC) {
    const script = [
      `export PATH="${binPosix}:$PATH"`,
      `_fnm_tag="init"`,
      `_ssh_tag="init"`,
      `_extra_path=""`,
      `if [ -f "${modeFilePath}" ]; then`,
      `  _mode="$(cat "${modeFilePath}")"`,
      `  case "$_mode" in`,
      `    fnm:*)`,
      `      _fnm_tag="\${_mode#fnm:}"`,
      `      _ssh_tag="\${_mode#fnm:}"`,
      `      ;;`,
      `    path:*)`,
      `      _extra_path="${homeDir}/extra-bin-\${_mode#path:}"`,
      `      ;;`,
      `  esac`,
      `fi`,
      `export FNM_MULTISHELL_PATH="${homeDir}/fnm_multishells/$_fnm_tag"`,
      `export PATH="$FNM_MULTISHELL_PATH/bin:$PATH"`,
      `export SSH_AUTH_SOCK="/tmp/ssh-agent-$_ssh_tag.sock"`,
      `export SSH_AGENT_PID="$_ssh_tag"`,
      `if [ -n "$_extra_path" ]; then export PATH="$PATH:$_extra_path"; fi`,
      ''
    ].join('\n')
    fs.writeFileSync(path.join(homeDir, '.zprofile'), script, 'utf8')
    fs.writeFileSync(path.join(homeDir, '.zshrc'), script, 'utf8')
  } else if (IS_WIN) {
    const psScript = [
      `$env:PATH = "${BIN_DIR};" + $env:PATH`,
      `$fnmTag = "init"`,
      `$extraPath = ""`,
      `if (Test-Path -LiteralPath "${modeFilePath}") {`,
      `  $m = (Get-Content -LiteralPath "${modeFilePath}" -Raw).Trim()`,
      `  if ($m.StartsWith("fnm:")) {`,
      `    $fnmTag = $m.Substring(4)`,
      `  } elseif ($m.StartsWith("path:")) {`,
      `    $extraPath = "${homeDir}\\extra-bin-" + $m.Substring(5)`,
      `  }`,
      `}`,
      `$env:FNM_MULTISHELL_PATH = "${homeDir}\\fnm_multishells\\" + $fnmTag`,
      `$env:PATH = ($env:FNM_MULTISHELL_PATH + "\\bin;") + $env:PATH`,
      `if ($extraPath) { $env:PATH = $env:PATH + ";" + $extraPath }`,
      ''
    ].join('\r\n')
    for (const sub of ['Documents\\PowerShell', 'Documents\\WindowsPowerShell']) {
      const dir = path.join(homeDir, sub)
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'Microsoft.PowerShell_profile.ps1'), psScript, 'utf8')
    }
  }
}

export class OrcaApp {
  constructor(runDir, options = {}) {
    this.runDir = runDir
    this.options = options
    this.homeDir = path.join(runDir, 'home')
    this.appHomeDir = IS_MAC ? process.env.HOME || this.homeDir : this.homeDir
    this.userDataDir = path.join(runDir, 'userData')
    this.wsDir = path.join(runDir, 'workspaces')
    this.tmpDir = path.join(runDir, 'tmp')
    this.xdgConfig = path.join(this.homeDir, '.config')
    this.xdgData = path.join(this.homeDir, '.local', 'share')
    this.xdgState = path.join(this.homeDir, '.local', 'state')
    this.xdgCache = path.join(this.homeDir, '.cache')
    this.shortRuntimeDir = IS_LINUX ? `/tmp/xr-${crypto.randomBytes(4).toString('hex')}` : path.join(runDir, 'xdg-rt')
    this.emptyGitConfig = path.join(runDir, 'empty.gitconfig')
    this.busProc = null
    this.keyringProc = null
    this.xvfbProc = null
    this.sinkProc = null
    this.electronProc = null
    this.browser = null
    this.page = null
    this.inspector = null
    this.busAddress = null
    this.display = null
    this.sinkPort = null
    this.cdpPort = null
    this.inspectPort = null
    this.busEnv = {}
    this.consoleLogs = []
    this.modeFile = path.join(runDir, 'shell-mode.txt')
    this.claudeServices = []
    this.repos = options.repos || []
  }

  prepareDirs() {
    for (const d of [
      this.runDir,
      this.homeDir,
      this.userDataDir,
      this.wsDir,
      this.tmpDir,
      this.xdgConfig,
      this.xdgData,
      this.xdgState,
      this.xdgCache,
      this.shortRuntimeDir,
      path.join(this.homeDir, '.orca')
    ]) {
      fs.mkdirSync(d, { recursive: true })
    }
    if (!fs.existsSync(this.emptyGitConfig)) {
      fs.writeFileSync(this.emptyGitConfig, '[user]\n\tname = QA User\n\temail = qa@example.invalid\n', 'utf8')
    }
    if (IS_LINUX) {
      fs.chmodSync(this.shortRuntimeDir, 0o700)
    }
    installIsolatedShellProfile(this.homeDir, this.modeFile)
  }

  seedOrcaData({ repos = [], codexAccounts = null, activeCodexId = null, claudeAccounts = null, activeClaudeId = null, extraSettings = {} } = {}) {
    const now = Date.now()
    const repoList = repos.length > 0 ? repos : this.repos
    const repoEntries = repoList.map((rPath, idx) => {
      const norm = rPath.replaceAll('\\', '/')
      return {
        id: idx === 0 ? 'repo-sample' : `repo-sample-${idx + 1}`,
        path: norm,
        displayName: path.basename(rPath) || `repo-${idx + 1}`,
        badgeColor: '#14b8a6',
        addedAt: now - 10_000 + idx,
        kind: 'git',
        agentWorkspaceTrust: 'pre-trust'
      }
    })
    const activeRepo = repoEntries[0]
    const activeWorktreeId = activeRepo ? `${activeRepo.id}::${activeRepo.path}` : null

    const codexManagedAccounts = []
    if (Array.isArray(codexAccounts) && codexAccounts.length > 0) {
      const codexConfig = `model = "gpt-5.4"\ncli_auth_credentials_store = "file"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\ncheck_for_update_on_startup = false\n`
      for (let i = 0; i < codexAccounts.length; i++) {
        const d = codexAccounts[i]
        const managedHomePath = path.join(this.userDataDir, 'codex-accounts', d.id, 'home')
        fs.mkdirSync(managedHomePath, { recursive: true })
        fs.writeFileSync(path.join(managedHomePath, '.orca-managed-home'), `${d.id}\n`)
        const jwt = makeCodexJwt(d.email, d.sub || `user_${d.id}`, d.provId)
        fs.writeFileSync(
          path.join(managedHomePath, 'auth.json'),
          JSON.stringify(
            {
              auth_mode: 'chatgpt',
              OPENAI_API_KEY: null,
              tokens: { id_token: jwt, access_token: jwt, refresh_token: `refresh-${d.id}`, account_id: d.provId },
              last_refresh: new Date().toISOString()
            },
            null,
            2
          ),
          IS_WIN ? undefined : { mode: 0o600 }
        )
        fs.writeFileSync(path.join(managedHomePath, 'config.toml'), codexConfig)
        codexManagedAccounts.push({
          id: d.id,
          email: d.email,
          displayName: d.name || d.email,
          managedHomePath,
          managedHomeRuntime: 'host',
          providerAccountId: d.provId,
          workspaceAccountId: d.provId,
          workspaceLabel: 'Plus',
          chatgptUser: { id: d.sub || `user_${d.id}`, email: d.email, lastAuthenticatedAt: now - 60_000 },
          createdAt: now - 120_000 + i,
          updatedAt: now - 120_000 + i,
          lastAuthenticatedAt: now - 120_000 + i
        })
      }
      const sysCodex = path.join(this.appHomeDir, '.codex')
      fs.mkdirSync(sysCodex, { recursive: true })
      const sysJwt = makeCodexJwt('codex-sys@example.invalid', 'user_sys', 'acct_system')
      fs.writeFileSync(
        path.join(sysCodex, 'auth.json'),
        JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: sysJwt, access_token: sysJwt, refresh_token: 'refresh-sys', account_id: 'acct_system' } }, null, 2)
      )
    }

    const claudeManagedAccounts = []
    if (Array.isArray(claudeAccounts) && claudeAccounts.length > 0) {
      const claudeBaseSettings = { skipDangerousModePermissionPrompt: true }
      const sysClaudeDir = path.join(this.appHomeDir, '.claude')
      fs.mkdirSync(sysClaudeDir, { recursive: true })
      fs.writeFileSync(path.join(sysClaudeDir, 'settings.json'), JSON.stringify(claudeBaseSettings, null, 2))
      const projMap = {}
      for (const r of repoList) {
        projMap[r] = { allowedTools: [], hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }
      }
      fs.writeFileSync(
        path.join(this.appHomeDir, '.claude.json'),
        JSON.stringify({ hasCompletedOnboarding: true, bypassPermissionsModeAccepted: true, projects: projMap }, null, 2)
      )
      for (let i = 0; i < claudeAccounts.length; i++) {
        const d = claudeAccounts[i]
        const profileRoot = path.join(this.userDataDir, 'claude-profiles', d.id)
        const managedAuthPath = path.join(profileRoot, 'home')
        fs.mkdirSync(managedAuthPath, { recursive: true })
        const hexTag = Buffer.from(`chk-${d.tag || i}`).toString('hex').padStart(12, '0').slice(-12)
        const accountUuid = `00000000-0000-4000-8000-${hexTag}`
        const orgUuid = `00000000-0000-4000-9000-${hexTag}`
        const credsStr = JSON.stringify(
          {
            claudeAiOauth: {
              accessToken: `sk-ant-oat01-synthetic-oauth-${d.tag || i}`,
              refreshToken: `sk-ant-ort01-synthetic-refresh-${d.tag || i}`,
              expiresAt: now + 30 * 86400 * 1000,
              scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
              subscriptionType: 'max',
              rateLimitTier: 'default_claude_max_20x'
            }
          },
          null,
          2
        )
        fs.writeFileSync(path.join(managedAuthPath, '.credentials.json'), credsStr, IS_WIN ? undefined : { mode: 0o600 })
        if (IS_MAC) {
          const svc = writeClaudeKeychain(managedAuthPath, credsStr)
          if (svc) this.claudeServices.push(svc)
        }
        fs.writeFileSync(
          path.join(managedAuthPath, '.claude.json'),
          JSON.stringify(
            {
              oauthAccount: {
                accountUuid,
                emailAddress: d.email,
                organizationUuid: orgUuid,
                organizationName: `Org ${(d.tag || String(i)).toUpperCase()}`,
                organizationRole: 'admin',
                billingType: 'stripe_subscription',
                displayName: d.name || d.email
              },
              hasCompletedOnboarding: true,
              bypassPermissionsModeAccepted: true,
              projects: projMap
            },
            null,
            2
          )
        )
        fs.writeFileSync(path.join(managedAuthPath, 'settings.json'), JSON.stringify(claudeBaseSettings, null, 2))
        claudeManagedAccounts.push({
          id: d.id,
          email: d.email,
          displayName: d.name || d.email,
          managedAuthPath: IS_WIN ? '' : managedAuthPath,
          managedAuthRuntime: 'host',
          authMethod: 'subscription-oauth',
          organizationUuid: orgUuid,
          organizationName: `Org ${(d.tag || String(i)).toUpperCase()}`,
          createdAt: now - 120_000 + i,
          updatedAt: now - 120_000 + i,
          lastAuthenticatedAt: now - 120_000 + i
        })
      }
    }

    const settings = {
      workspaceDir: this.wsDir,
      machineName: 'Desktop Check',
      agentDefaultSurface: this.options.surface || 'terminal',
      agentStatusHooksEnabled: true,
      claudeOAuthUsageEnabled: false,
      codexShareHistoryAcrossAccounts: true,
      automaticAccountSwitching: true,
      nativeChatAutoContinueAfterUsageLimit: true,
      nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
      nativeChatInheritShellEnvironment: Boolean(this.options.inheritShellEnv),
      antigravityAccountSwitchRunningSessions: 'restart',
      claudeAccountSwitchRunningSessions: 'ask',
      statusBarUsageMode: 'verbose',
      usagePercentageDisplay: 'used',
      automaticUpdateMode: 'off',
      automaticUpdates: false,
      checkAgentCliUpdates: false,
      nativeChatProviders: {
        claude: Boolean(this.options.nativeChatAll || this.options.nativeChatClaude),
        codex: Boolean(this.options.nativeChatAll || this.options.nativeChatCodex),
        antigravity: Boolean(this.options.nativeChatAll || this.options.nativeChatAgy)
      },
      // NEVER set agentCmdOverrides: all stand-ins live on PATH!
      telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false },
      automaticAccountSwitchFloors: { codex: now - 60_000, claude: now - 60_000, antigravity: now - 60_000 },
      ...(codexManagedAccounts.length > 0
        ? {
            codexManagedAccounts,
            activeCodexManagedAccountId: activeCodexId || codexManagedAccounts[0].id,
            activeCodexManagedAccountIdsByRuntime: { host: activeCodexId || codexManagedAccounts[0].id, wsl: {} }
          }
        : {}),
      ...(claudeManagedAccounts.length > 0
        ? {
            claudeManagedAccounts,
            activeClaudeManagedAccountId: activeClaudeId || claudeManagedAccounts[0].id,
            activeClaudeManagedAccountIdsByRuntime: { host: activeClaudeId || claudeManagedAccounts[0].id, wsl: {} }
          }
        : {}),
      providerAccountOrder: {
        ...(codexManagedAccounts.length > 0 ? { codex: codexManagedAccounts.map((a) => a.id) } : {}),
        ...(claudeManagedAccounts.length > 0 ? { claude: claudeManagedAccounts.map((a) => a.id) } : {})
      },
      ...(this.options.settings || {}),
      ...extraSettings
    }

    const orcaData = {
      schemaVersion: 2,
      repos: repoEntries,
      settings,
      ui: {
        ...(activeWorktreeId ? { activeWorktreeId } : {}),
        ...(activeRepo ? { activeRepoId: activeRepo.id } : {}),
        contextualToursAutoEligible: false,
        usagePercentageDisplayChangeNoticeDismissed: true,
        starNagCompleted: true
      },
      onboarding: {
        flowVersion: 4,
        closedAt: now - 5000,
        outcome: 'completed',
        lastCompletedStep: 5
      }
    }
    fs.writeFileSync(path.join(this.userDataDir, 'orca-data.json'), `${JSON.stringify(orcaData, null, 2)}\n`, 'utf8')
    fs.writeFileSync(path.join(this.userDataDir, 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  }

  writeAgyLogin(tag, sub, gen = 1) {
    const obj = makeAgyTokenObj(tag, sub, gen)
    const jsonStr = JSON.stringify(obj)
    if (IS_LINUX) {
      const dir = path.join(this.homeDir, '.gemini', 'antigravity-cli')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'antigravity-oauth-token'), jsonStr, { mode: 0o600 })
      return
    }
    if (IS_MAC) {
      const tokFile = path.join(this.homeDir, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
      try { if (fs.existsSync(tokFile)) fs.unlinkSync(tokFile) } catch {}
      const encoded = `go-keyring-base64:${Buffer.from(jsonStr, 'utf8').toString('base64')}`
      const kc = KEYCHAIN_PATH ? ` "${KEYCHAIN_PATH}"` : ''
      const input = `add-generic-password -U -s "gemini" -a "antigravity" -w ${encoded}${kc}\n`
      const r = spawnSync('/usr/bin/security', ['-i'], { input, encoding: 'utf8', timeout: 5000 })
      if (r.status !== 0) throw new Error(`Keychain write failed: ${r.stderr}`)
      return
    }
    if (IS_WIN) {
      const tmp = path.join(this.runDir, `seed-cred-${tag}-${Date.now()}.json`)
      fs.writeFileSync(tmp, jsonStr, 'utf8')
      try {
        const r = spawnSync(CRED_TOOL, ['write', 'gemini:antigravity', 'antigravity', tmp], { encoding: 'utf8', timeout: 8000 })
        if (r.status !== 0) throw new Error(`cred-tool write failed: ${r.stderr || r.stdout}`)
      } finally {
        try { fs.unlinkSync(tmp) } catch {}
      }
    }
  }

  async startInfra() {
    this.prepareDirs()
    if (!fs.existsSync(path.join(this.userDataDir, 'orca-data.json'))) {
      this.seedOrcaData()
    }

    this.sinkPort = await freePort()
    const sinkLog = path.join(this.runDir, 'sink-proxy.log')
    this.sinkProc = spawn(process.execPath, [path.join(HARNESS_DIR, 'sink-proxy.mjs'), String(this.sinkPort), sinkLog], {
      stdio: 'ignore'
    })
    await sleep(250)

    if (IS_LINUX) {
      if (!process.env.DISPLAY) {
        const dispNum = 40 + (crypto.randomBytes(1)[0] % 50)
        this.display = `:${dispNum}`
        this.xvfbProc = spawn('Xvfb', [this.display, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], {
          stdio: 'ignore'
        })
        await sleep(500)
      } else {
        this.display = process.env.DISPLAY
      }

      const krCtrl = path.join(this.shortRuntimeDir, 'keyring')
      fs.mkdirSync(krCtrl, { recursive: true, mode: 0o700 })
      const baseBusEnv = {
        ...process.env,
        HOME: this.homeDir,
        XDG_CONFIG_HOME: this.xdgConfig,
        XDG_DATA_HOME: this.xdgData,
        XDG_STATE_HOME: this.xdgState,
        XDG_CACHE_HOME: this.xdgCache,
        XDG_RUNTIME_DIR: this.shortRuntimeDir,
        LANG: 'C.UTF-8'
      }
      this.busProc = spawn(
        'dbus-daemon',
        [`--config-file=${path.join(HARNESS_DIR, 'bus.conf')}`, '--nofork', '--print-address=1'],
        { env: baseBusEnv, stdio: ['ignore', 'pipe', 'pipe'] }
      )
      this.busAddress = await new Promise((resolve, reject) => {
        let out = ''
        const timer = setTimeout(() => reject(new Error('dbus-daemon address timeout')), 8000)
        this.busProc.stdout.on('data', (d) => {
          out += d.toString('utf8')
          if (out.includes('\n')) {
            clearTimeout(timer)
            resolve(out.trim().split('\n')[0])
          }
        })
        this.busProc.on('error', (e) => { clearTimeout(timer); reject(e) })
      })
      if (this.busAddress.includes('/run/user/')) {
        throw new Error(`Refusing host session bus: ${this.busAddress}`)
      }

      this.busEnv = {
        HOME: this.homeDir,
        XDG_CONFIG_HOME: this.xdgConfig,
        XDG_DATA_HOME: this.xdgData,
        XDG_STATE_HOME: this.xdgState,
        XDG_CACHE_HOME: this.xdgCache,
        XDG_RUNTIME_DIR: this.shortRuntimeDir,
        DBUS_SESSION_BUS_ADDRESS: this.busAddress
      }

      const krLog = fs.openSync(path.join(this.runDir, 'gnome-keyring.log'), 'a')
      this.keyringProc = spawn(
        'gnome-keyring-daemon',
        ['--foreground', '--unlock', '--components=secrets', `--control-directory=${krCtrl}`],
        { env: { ...baseBusEnv, DBUS_SESSION_BUS_ADDRESS: this.busAddress }, stdio: ['pipe', krLog, krLog] }
      )
      fs.closeSync(krLog)
      this.keyringProc.stdin.write('invented-qa-keyring-password\n')
      this.keyringProc.stdin.end()

      const krPid = this.keyringProc.pid
      let busctlOk = false
      let busctlOut = ''
      for (let i = 0; i < 60; i++) {
        const r = spawnSync('busctl', ['--user', 'status', 'org.freedesktop.secrets'], {
          env: { ...baseBusEnv, DBUS_SESSION_BUS_ADDRESS: this.busAddress },
          encoding: 'utf8',
          timeout: 3000
        })
        if (r.status === 0 && (r.stdout || '').includes(`PID=${krPid}`)) {
          busctlOk = true
          busctlOut = r.stdout
          break
        }
        await sleep(120)
      }
      if (!busctlOk) throw new Error(`Private gnome-keyring-daemon PID=${krPid} did not own org.freedesktop.secrets`)

      const stStore = spawnSync('secret-tool', ['store', '--label=probe', 'probe', String(krPid)], {
        input: 'ok-val',
        env: { ...baseBusEnv, DBUS_SESSION_BUS_ADDRESS: this.busAddress },
        encoding: 'utf8',
        timeout: 4000
      })
      const stLookup = spawnSync('secret-tool', ['lookup', 'probe', String(krPid)], {
        env: { ...baseBusEnv, DBUS_SESSION_BUS_ADDRESS: this.busAddress },
        encoding: 'utf8',
        timeout: 4000
      })
      spawnSync('secret-tool', ['clear', 'probe', String(krPid)], {
        env: { ...baseBusEnv, DBUS_SESSION_BUS_ADDRESS: this.busAddress },
        timeout: 4000
      })
      if (stStore.status !== 0 || (stLookup.stdout || '').trim() !== 'ok-val') {
        throw new Error(`Private gnome-keyring secret-tool probe failed: ${stStore.stderr}`)
      }
      const proofFile = path.join(OUT_DIR, 'busctl.txt')
      if (!fs.existsSync(proofFile)) {
        fs.writeFileSync(
          proofFile,
          `DBUS_SESSION_BUS_ADDRESS=${this.busAddress}\n${busctlOut}\nsecret-tool roundtrip: OK (PID=${krPid})\n`,
          'utf8'
        )
      }
    } else if (IS_MAC) {
      clearMacKeychainItems()
    } else if (IS_WIN) {
      clearWinCredMan()
    }
  }

  buildAppEnv() {
    const cleanPathParts = (process.env.PATH || '')
      .split(path.delimiter)
      .filter((p) => p && !/[/\\](agy|codex|claude|opencode|devin|muse)([/\\]|$)/i.test(p))

    const env = {
      ...process.env,
      ...this.busEnv,
      PATH: IS_MAC ? `${BIN_DIR}:/usr/bin:/bin:/usr/sbin:/sbin` : [BIN_DIR, ...cleanPathParts].join(path.delimiter),
      HOME: this.appHomeDir,
      USERPROFILE: this.appHomeDir,
      ORCA_BACKGROUND_LAUNCH: '1',
      ORCA_E2E_USER_DATA_DIR: this.userDataDir,
      ORCA_E2E_HOME_DIR: this.appHomeDir,
      DISABLE_AUTOUPDATER: '1',
      ORCA_DISABLE_AUTO_UPDATE: '1',
      AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      DO_NOT_TRACK: '1',
      HTTP_PROXY: `http://127.0.0.1:${this.sinkPort}`,
      HTTPS_PROXY: `http://127.0.0.1:${this.sinkPort}`,
      ALL_PROXY: `http://127.0.0.1:${this.sinkPort}`,
      NO_PROXY: '127.0.0.1,localhost,::1',
      GIT_CONFIG_GLOBAL: this.emptyGitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      CHECK_WORK_DIR: WORK_DIR,
      CHECK_AGY_RUN_DIR: this.runDir,
      CHECK_AGY_LOG: path.join(this.runDir, 'agy-events.jsonl'),
      CHECK_CODEX_LOG: path.join(this.runDir, 'codex-events.jsonl'),
      CHECK_CLAUDE_LOG: path.join(this.runDir, 'claude-events.jsonl'),
      CHECK_AGY_SCENARIO: path.join(this.runDir, 'scenario.json'),
      CHECK_NODE_BIN: process.execPath,
      CHECK_HARNESS_DIR: HARNESS_DIR,
      ...(this.options.extraEnv || {})
    }
    if (IS_LINUX) {
      env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = '1'
      env.DISPLAY = this.display
      env.SHELL = '/bin/bash'
    } else if (IS_MAC) {
      env.SHELL = '/bin/zsh'
      env.ZDOTDIR = this.homeDir
      env.PS1 = '$ '
      env.PROMPT = '$ '
      env.CHECK_MAC_KEYCHAIN = KEYCHAIN_PATH
      delete env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE
      if (!this.options.enableLoginShell) {
        env.ORCA_DISABLE_MACOS_LOGIN_SHELL = '1'
      } else {
        delete env.ORCA_DISABLE_MACOS_LOGIN_SHELL
      }
    } else if (IS_WIN) {
      const drive = path.parse(this.homeDir).root.slice(0, 2)
      env.HOMEDRIVE = drive
      env.HOMEPATH = this.homeDir.slice(2)
      env.APPDATA = path.join(this.homeDir, 'AppData', 'Roaming')
      env.LOCALAPPDATA = path.join(this.homeDir, 'AppData', 'Local')
      env.XDG_CONFIG_HOME = this.xdgConfig
      env.XDG_DATA_HOME = this.xdgData
      env.XDG_STATE_HOME = this.xdgState
      env.XDG_CACHE_HOME = this.xdgCache
      env.TEMP = this.tmpDir
      env.TMP = this.tmpDir
      fs.mkdirSync(env.APPDATA, { recursive: true })
      fs.mkdirSync(env.LOCALAPPDATA, { recursive: true })
      if (process.env.PSModuleAnalysisCachePath) {
        env.PSModuleAnalysisCachePath = process.env.PSModuleAnalysisCachePath
      }
    }
    return env
  }

  async launchElectron(extraArgs = []) {
    this.cdpPort = await freePort()
    this.inspectPort = this.options.withInspector ? await freePort() : null
    const args = [
      `--user-data-dir=${this.userDataDir}`,
      `--remote-debugging-port=${this.cdpPort}`,
      '--remote-debugging-address=127.0.0.1',
      '--window-size=1280,800',
      '--disable-gpu',
      ...(IS_LINUX ? ['--no-sandbox', '--disable-dev-shm-usage', '--password-store=gnome-libsecret'] : []),
      ...(this.inspectPort ? [`--inspect=127.0.0.1:${this.inspectPort}`] : []),
      ...extraArgs
    ]
    log(`[boot] launching ${path.basename(ELECTRON_BIN)} cdp=${this.cdpPort} inspect=${this.inspectPort || 'none'} runDir=${path.basename(this.runDir)}`)
    const logFd = fs.openSync(path.join(this.runDir, 'electron-stderr.log'), 'a')
    this.electronProc = spawn(ELECTRON_BIN, args, {
      env: this.buildAppEnv(),
      stdio: ['ignore', logFd, logFd]
    })
    fs.closeSync(logFd)

    const cdpUntil = Date.now() + 45_000
    let connected = false
    while (Date.now() < cdpUntil) {
      if (this.electronProc.exitCode !== null) {
        throw new Error(`Electron exited early code=${this.electronProc.exitCode} signal=${this.electronProc.signalCode}`)
      }
      try {
        const res = await fetch(`http://127.0.0.1:${this.cdpPort}/json/version`, { signal: AbortSignal.timeout(2000) })
        if (res.ok) {
          this.browser = await chromium.connectOverCDP(`http://127.0.0.1:${this.cdpPort}`, { timeout: 25_000 })
          connected = true
          break
        }
      } catch {}
      await sleep(250)
    }
    if (!connected) {
      const tail = fs.existsSync(path.join(this.runDir, 'electron-stderr.log'))
        ? fs.readFileSync(path.join(this.runDir, 'electron-stderr.log'), 'utf8').slice(-1500)
        : ''
      throw new Error(`Timed out waiting for Electron CDP (exit=${this.electronProc.exitCode}). Log tail:\n${tail}`)
    }
    log(`[boot] CDP connected (${path.basename(this.runDir)})`)

    const pageUntil = Date.now() + 45_000
    while (Date.now() < pageUntil) {
      for (const ctx of this.browser.contexts()) {
        for (const p of ctx.pages()) {
          try {
            const ok = await Promise.race([
              p.evaluate(() => Boolean(window.api?.runtime?.call && window.api?.pty && window.api?.repos)),
              sleep(4000).then(() => false)
            ])
            if (ok) {
              this.page = p
              break
            }
          } catch {}
        }
        if (this.page) break
      }
      if (this.page) break
      await sleep(250)
    }
    if (!this.page) throw new Error('Timed out waiting for Orca renderer page')
    log(`[boot] renderer page ready (${path.basename(this.runDir)})`)

    await Promise.race([this.page.setViewportSize({ width: 1280, height: 800 }), sleep(5000)]).catch(() => {})
    await sleep(1000)
    await this.dismissPopups()

    if (this.inspectPort) {
      this.inspector = await connectInspector({
        port: this.inspectPort,
        asarPath: ASAR_PATH,
        logFile: path.join(this.runDir, 'inspector.jsonl')
      })
      log(`[boot] inspector attached (${path.basename(this.runDir)})`)
    }

    this.page.on('console', (msg) => {
      this.consoleLogs.push(`[${msg.type()}] ${msg.text()}`)
    })
  }

  async dismissPopups() {
    for (let r = 0; r < 3; r++) {
      const clicked = await this.page
        .evaluate(() => {
          let c = 0
          for (const b of document.querySelectorAll('button')) {
            const t = (b.textContent || '').trim()
            const rect = b.getBoundingClientRect()
            if (rect.width <= 0 || rect.height <= 0) continue
            if (/^(Keep Minimal|Stay in terminal|Got it|Dismiss|Skip|Not now|Maybe later|Later|No thanks|Skip tour)$/i.test(t)) {
              b.click()
              c++
            }
          }
          return c
        })
        .catch(() => 0)
      if (!clicked) break
      await sleep(200)
    }
  }

  async start(extraArgs = []) {
    await this.startInfra()
    await this.launchElectron(extraArgs)
  }

  async rpc(method, params = {}, withOrch = false, timeoutMs = 45_000) {
    const payload = {
      method,
      params,
      ...(withOrch ? { orchestration: { contractVersion: 1, requestId: crypto.randomUUID() } } : {})
    }
    const resp = await Promise.race([
      this.page.evaluate((a) => window.api.runtime.call(a), payload),
      sleep(timeoutMs).then(() => {
        throw new Error(`RPC ${method} timed out after ${timeoutMs}ms`)
      })
    ])
    if (!resp || resp.ok === false) {
      throw new Error(`RPC ${method} failed: ${JSON.stringify(resp?.error || resp)}`)
    }
    return resp.result ?? resp.data ?? resp
  }

  async launchAgent(agent, { worktreeDir, surface = 'terminal', presentation = 'focused', prompt = null } = {}) {
    const launch = await this.rpc('agent.launch', {
      agent,
      surface,
      target: { kind: 'existing', worktree: `path:${worktreeDir}` },
      ...(prompt ? { prompt: { text: prompt, delivery: 'submit' } } : {}),
      presentation
    })
    if (surface === 'chat') {
      return {
        launch,
        sessionId: launch?.outcome?.sessionId ?? launch?.sessionId ?? launch?.outcome?.chatId ?? launch?.chatId,
        tabId: launch?.outcome?.tabId ?? launch?.tabId
      }
    }
    const paneKey = launch?.outcome?.paneKey ?? launch?.paneKey
    const tabId = launch?.outcome?.tabId ?? launch?.tabId
    const handle = launch?.outcome?.handle ?? launch?.handle ?? paneKey
    const dead = Date.now() + 10_000
    while (Date.now() < dead) {
      const ptys = await this.listPtys()
      const found = ptys.find((p) => paneKey && p.paneKey === paneKey)
      if (found) return { ptyId: found.id, paneKey: found.paneKey || paneKey, tabId: found.tabId || tabId, handle, launch }
      await sleep(200)
    }
    return { ptyId: null, paneKey, tabId, handle, launch }
  }

  async sendTerminal(term, data) {
    let ptyId = term?.ptyId || null
    if (!ptyId && term?.paneKey) {
      const ptys = await this.listPtys()
      const found = ptys.find((p) => p.paneKey === term.paneKey)
      if (found) {
        ptyId = found.id
        term.ptyId = ptyId
      }
    }
    if (ptyId) {
      await this.writePty(ptyId, data)
      return
    }
    if (term?.handle) {
      const hasEnter = data.endsWith('\r') || data.endsWith('\n')
      const clean = hasEnter ? data.replace(/[\r\n]+$/, '') : data
      await this.rpc('terminal.send', {
        terminal: term.handle,
        text: clean,
        ...(hasEnter ? { enter: true } : {})
      })
      return
    }
    throw new Error(`Cannot write to terminal without ptyId or handle: ${JSON.stringify(term)}`)
  }

  async wakeWorktree(repoDir, tabId) {
    await this.rpc('session.tabs.activate', { worktree: `path:${repoDir}`, tabId }).catch(() => {})
    await sleep(300)
    // Click sleeping workspace or tab button in renderer UI to trigger desktop wake
    await this.page
      .evaluate((tid) => {
        const byTab =
          document.querySelector(`[data-tab-id="${tid}"]`) ||
          document.querySelector(`[data-testid="tab-${tid}"]`)
        if (byTab) {
          byTab.click()
          return 'tab'
        }
        for (const el of document.querySelectorAll('button, [role="tab"], [role="button"]')) {
          const t = (el.textContent || '').trim()
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) continue
          if (/^(Wake|Resume|Wake workspace|Click to wake)$/i.test(t)) {
            el.click()
            return `btn:${t}`
          }
        }
        // Fallback: click the sidebar workspace entry for 'repo'
        for (const el of document.querySelectorAll('[data-worktree-id], aside button, nav button')) {
          const t = (el.textContent || '').trim()
          const r = el.getBoundingClientRect()
          if (r.width <= 0 || r.height <= 0) continue
          if (t === 'main' || t === 'repo' || t.includes('main')) {
            el.click()
            return `ws:${t}`
          }
        }
        return 'none'
      }, tabId)
      .catch(() => 'err')
  }

  async listPtys() {
    return (await this.page.evaluate(() => window.api.pty.listSessions())) || []
  }

  async writePty(ptyId, data) {
    await this.page.evaluate(({ id, d }) => window.api.pty.write(id, d, 'driving'), { id: ptyId, d: data })
  }

  async readToasts() {
    return await this.page.evaluate(() => {
      const nodes = [...document.querySelectorAll('[data-sonner-toast], [role="status"], [role="alert"], .sonner-toast')]
      return nodes.map((n) => (n.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    })
  }

  verifyTerminalHost() {
    const expectedSet = new Set(TERM_HOST_SHA.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))
    if (expectedSet.size === 0) return { skipped: true }
    const live = []
    if (IS_LINUX) {
      for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
        try {
          const cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ')
          if (!cmd.includes('orca-terminal-host') || !cmd.includes(this.userDataDir)) continue
          const exe = fs.readlinkSync(`/proc/${pid}/exe`)
          if (path.basename(exe) !== 'orca-terminal-host') continue
          const sha = sha256File(exe)
          live.push({ pid: Number(pid), exe, sha, match: expectedSet.has(sha) })
        } catch {}
      }
    } else if (IS_MAC) {
      const out = spawnSync('ps', ['-ax', '-o', 'pid=,args='], { encoding: 'utf8', timeout: 6000 }).stdout || ''
      for (const line of out.split('\n')) {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line)
        if (!m) continue
        const [, pidStr, cmd] = m
        if (!cmd.includes('orca-terminal-host') || !cmd.includes(this.userDataDir)) continue
        const lsof = spawnSync('lsof', ['-a', '-p', pidStr, '-d', 'txt', '-Fn'], { encoding: 'utf8', timeout: 5000 }).stdout || ''
        const exeLine = lsof.split('\n').find((l) => l.startsWith('n') && l.includes('orca-terminal-host'))
        const exe = exeLine ? exeLine.slice(1).trim() : TERM_HOST_BIN
        const sha = fs.existsSync(exe) ? sha256File(exe) : ''
        live.push({ pid: Number(pidStr), exe, sha, match: expectedSet.has(sha) })
      }
    } else if (IS_WIN) {
      const ps = `Get-CimInstance Win32_Process -Filter "Name='orca-terminal-host.exe'" | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`
      const r = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 10_000 })
      let items = []
      try {
        const parsed = JSON.parse((r.stdout || '').trim() || '[]')
        items = Array.isArray(parsed) ? parsed : [parsed]
      } catch {}
      for (const x of items) {
        if (!x || !x.ExecutablePath) continue
        const sha = fs.existsSync(x.ExecutablePath) ? sha256File(x.ExecutablePath) : ''
        live.push({ pid: x.ProcessId, exe: x.ExecutablePath, sha, match: expectedSet.has(sha) })
      }
    }
    return { expectedSha: TERM_HOST_SHA, live, ok: live.length > 0 && live.every((x) => x.match) }
  }

  stopOwnTerminalHost() {
    const proof = this.verifyTerminalHost()
    for (const item of proof?.live || []) {
      if (!item?.pid) continue
      try {
        if (IS_WIN) {
          spawnSync('taskkill', ['/PID', String(item.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 })
        } else {
          process.kill(Number(item.pid), 'SIGTERM')
        }
      } catch {}
    }
  }

  async quitClean() {
    if (this.inspector) {
      await Promise.race([this.inspector.clearHold().catch(() => {}), sleep(1500)])
      this.inspector.close()
      this.inspector = null
    }
    if (this.browser) {
      const b = this.browser
      this.browser = null
      this.page = null
      try {
        const s = await Promise.race([b.newBrowserCDPSession(), sleep(2000).then(() => null)])
        if (s) await Promise.race([s.send('Browser.close').catch(() => {}), sleep(3000)])
      } catch {}
      await Promise.race([b.close().catch(() => {}), sleep(1500)])
    }
    if (this.electronProc && this.electronProc.exitCode === null) {
      for (let i = 0; i < 80 && this.electronProc.exitCode === null; i++) await sleep(150)
      if (this.electronProc.exitCode === null) {
        if (IS_WIN) {
          spawnSync('taskkill', ['/PID', String(this.electronProc.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 })
        } else {
          try { this.electronProc.kill('SIGKILL') } catch {}
        }
      }
    }
    this.electronProc = null
  }

  async stop() {
    await this.quitClean()
    for (const p of [this.keyringProc, this.busProc, this.xvfbProc, this.sinkProc]) {
      if (p && p.exitCode === null) {
        try { p.kill('SIGTERM') } catch {}
      }
    }
    await sleep(300)
    for (const p of [this.keyringProc, this.busProc, this.xvfbProc, this.sinkProc]) {
      if (p && p.exitCode === null) {
        try { p.kill('SIGKILL') } catch {}
      }
    }
    if (IS_LINUX && this.shortRuntimeDir.startsWith('/tmp/xr-')) {
      try { fs.rmSync(this.shortRuntimeDir, { recursive: true, force: true }) } catch {}
    }
    if (IS_MAC) clearMacKeychainItems(this.claudeServices)
    if (IS_WIN) clearWinCredMan()
  }
}

export async function seedAntigravityAccounts(app, defs, initialSelect = 'a') {
  const ids = {}
  for (const d of defs) {
    app.writeAgyLogin(d.tag, d.sub, d.gen || 1)
    const added = await app.rpc('accounts.antigravityAddCurrent', { runtime: 'host' })
    const list = added?.accounts || (await app.rpc('accounts.antigravityList', { runtime: 'host' }))?.accounts || []
    const found = list.find((a) => a.subject === d.sub || (a.email || '').toLowerCase() === `${d.tag}@example.invalid`)
    if (!found) throw new Error(`Could not find added antigravity account ${d.tag}: ${JSON.stringify(list)}`)
    ids[d.tag] = found.id
    if (d.name) {
      await app.rpc('accounts.antigravityRename', {
        target: { runtime: 'host' },
        accountId: found.id,
        displayName: d.name
      })
    }
  }
  await app.rpc('accounts.antigravityReorder', {
    target: { runtime: 'host' },
    accountIds: defs.map((d) => ids[d.tag])
  })
  await app.rpc('accounts.antigravitySelect', {
    target: { runtime: 'host' },
    accountId: ids[initialSelect],
    runningSessions: 'keep'
  })
  return ids
}

export async function waitFor(fn, timeoutMs = 20_000, intervalMs = 150, desc = 'condition') {
  const until = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < until) {
    try {
      const val = await fn()
      if (val) return val
    } catch (err) {
      lastErr = err
    }
    await sleep(intervalMs)
  }
  throw new Error(`Timed out waiting for ${desc}${lastErr ? ` (last error: ${lastErr.message})` : ''}`)
}
