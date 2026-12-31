#!/usr/bin/env node
import crypto from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'

const isWin = process.platform === 'win32'
try {
  process.title = 'claude'
  if (process.platform === 'linux') fs.writeFileSync('/proc/self/comm', 'claude')
} catch {}

const argv = process.argv.slice(2)
if (argv.includes('--version') || argv.includes('-v') || argv.includes('-V')) {
  process.stdout.write('2.1.354 (Claude Code)\n')
  process.exit(0)
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('Usage: claude [options] [prompt]\n  --dangerously-skip-permissions\n  --resume <id>\n')
  process.exit(0)
}

const homeDir = isWin ? process.env.USERPROFILE || process.env.HOME || '' : process.env.HOME || ''
const claudeDir = process.env.CLAUDE_CONFIG_DIR || path.join(homeDir, '.claude')
const runDir = process.env.CHECK_AGY_RUN_DIR || path.dirname(process.env.CHECK_CLAUDE_LOG || path.resolve(path.dirname(process.argv[1]), '..'))
const logPath = process.env.CHECK_CLAUDE_LOG || path.join(runDir, 'claude-events.jsonl')
const parentPid = Number(process.env.CHECK_AGENT_PID || process.pid)

function readStartupAccount() {
  try {
    let email = null
    for (const cand of [path.join(claudeDir, '.claude.json'), path.join(homeDir, '.claude.json')]) {
      if (!fs.existsSync(cand)) continue
      const s = JSON.parse(fs.readFileSync(cand, 'utf8'))
      if (s?.oauthAccount?.emailAddress) {
        email = s.oauthAccount.emailAddress
        break
      }
    }
    let account = 'unknown'
    const lower = claudeDir.toLowerCase()
    if (lower.includes('custom-claude')) account = 'Custom'
    else if (String(email || '').startsWith('claude-a@') || lower.includes('claude-acct-a')) account = 'A'
    else if (String(email || '').startsWith('claude-b@') || lower.includes('claude-acct-b')) account = 'B'
    else if (String(email || '').startsWith('claude-c@') || lower.includes('claude-acct-c')) account = 'C'
    else if (String(email || '').startsWith('claude-z@') || lower.includes('claude-acct-z')) account = 'Z'
    else if (String(email || '').startsWith('claude-sys@')) account = 'System'
    return { account, email, configDir: claudeDir }
  } catch {
    return { account: 'error', email: null, configDir: claudeDir }
  }
}

const startup = readStartupAccount()

function logEvent(event, extra = {}) {
  try {
    fs.mkdirSync(path.dirname(logPath), { recursive: true })
    fs.appendFileSync(
      logPath,
      `${JSON.stringify({
        t: Date.now(),
        pid: parentPid,
        account: startup.account,
        email: startup.email,
        configDir: startup.configDir,
        customFlag: process.env.CUSTOM_AGENT_FLAG || null,
        ownLoginEnv: process.env.ORCA_CUSTOM_CLAUDE_OWN_LOGIN || null,
        paneKey: process.env.ORCA_PANE_KEY || null,
        event,
        ...extra
      })}\n`
    )
  } catch {}
}

function opt(names) {
  for (const n of names) {
    const eq = argv.find((a) => a.startsWith(`${n}=`))
    if (eq !== undefined) return eq.slice(n.length + 1)
    const i = argv.indexOf(n)
    if (i >= 0 && i + 1 < argv.length) return argv[i + 1]
  }
  return undefined
}

const resumedId = opt(['--resume', '-r'])
const explicitSessionId = opt(['--session-id'])
const conversationId = resumedId || explicitSessionId || crypto.randomUUID()
const cwd = process.cwd()

// Native chat stream-json mode (Case E)
const outputFmt = opt(['--output-format'])
const inputFmt = opt(['--input-format'])
if (outputFmt === 'stream-json' || inputFmt === 'stream-json') {
  const sendFrame = (obj) => {
    process.stdout.write(`${JSON.stringify(obj)}\n`)
  }
  logEvent('chat_start', { argv, conversationId, resumed: Boolean(resumedId) })
  sendFrame({
    type: 'system',
    subtype: 'init',
    session_id: conversationId,
    cwd,
    model: opt(['--model']) || 'claude-sonnet-4-6',
    tools: [],
    permissionMode: 'default',
    claude_code_version: '2.1.354'
  })
  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.type === 'control_request') {
      const reqId = msg.request_id
      const sub = msg.request?.subtype
      sendFrame({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: reqId,
          response:
            sub === 'initialize'
              ? {
                  commands: [],
                  output_style: 'default',
                  available_output_styles: ['default'],
                  models: [{ value: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6' }]
                }
              : {}
        }
      })
      return
    }
    if (msg.type === 'user') {
      const text =
        typeof msg.message?.content === 'string'
          ? msg.message.content
          : Array.isArray(msg.message?.content)
            ? msg.message.content.map((c) => c?.text || '').join('\n')
            : ''
      const reply = `Claude chat reply on Account ${startup.account} (${conversationId})`
      logEvent('chat_turn', { conversationId, prompt: text.slice(0, 200) })
      sendFrame({
        type: 'assistant',
        uuid: crypto.randomUUID(),
        session_id: conversationId,
        message: {
          id: `msg_${crypto.randomUUID().slice(0, 8)}`,
          role: 'assistant',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: reply }]
        }
      })
      sendFrame({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: conversationId,
        result: reply,
        duration_ms: 25,
        num_turns: 1
      })
    }
  })
  rl.on('close', () => process.exit(0))
  process.on('SIGTERM', () => process.exit(0))
  // Keep alive in chat mode
  await new Promise(() => {})
}

const slug = cwd.replace(/[^a-zA-Z0-9]/g, '-')
const projDir = path.join(claudeDir, 'projects', slug)
fs.mkdirSync(projDir, { recursive: true })
const transcriptPath = path.join(projDir, `${conversationId}.jsonl`)

function appendTranscript(role, text) {
  try {
    fs.appendFileSync(
      transcriptPath,
      `${JSON.stringify({ type: role, sessionId: conversationId, message: { role, content: text }, timestamp: new Date().toISOString() })}\n`
    )
  } catch {}
}

function postDirectHook(eventName, payloadObj) {
  try {
    let port = process.env.ORCA_AGENT_HOOK_PORT || ''
    let token = process.env.ORCA_AGENT_HOOK_TOKEN || ''
    const ep = process.env.ORCA_AGENT_HOOK_ENDPOINT
    if (ep && fs.existsSync(ep)) {
      const txt = fs.readFileSync(ep, 'utf8')
      for (const line of txt.split(/\r?\n/)) {
        const m = /^(?:export\s+)?(ORCA_AGENT_HOOK_PORT|ORCA_AGENT_HOOK_TOKEN)=['"]?([^'"]+)['"]?/.exec(line.trim())
        if (m) {
          if (m[1] === 'ORCA_AGENT_HOOK_PORT') port = m[2]
          if (m[1] === 'ORCA_AGENT_HOOK_TOKEN') token = m[2]
        }
      }
    }
    if (!port || !token || !process.env.ORCA_PANE_KEY) return
    const body = JSON.stringify({
      paneKey: process.env.ORCA_PANE_KEY,
      tabId: process.env.ORCA_TAB_ID || undefined,
      worktreeId: process.env.ORCA_WORKTREE_ID || undefined,
      launchToken: process.env.ORCA_AGENT_LAUNCH_TOKEN || undefined,
      hookEventName: eventName,
      env: process.env.ORCA_AGENT_HOOK_ENV || 'production',
      payload: payloadObj
    })
    const hookPath = process.env.ORCA_CUSTOM_HOOK_PATH || '/hook/claude'
    const req = http.request({
      hostname: '127.0.0.1',
      port: Number(port),
      path: hookPath,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'X-Orca-Agent-Hook-Token': token,
        Connection: 'close'
      },
      timeout: 3000
    })
    req.on('error', () => {})
    req.end(body)
  } catch {}
}

function invokeClaudeHook(eventName, extra = {}) {
  const payloadObj = {
    hook_event_name: eventName,
    session_id: conversationId,
    transcript_path: transcriptPath,
    cwd,
    model: opt(['--model']) || 'claude-sonnet-4-6',
    ...extra
  }
  const payload = JSON.stringify(payloadObj)
  const pluginDirs = []
  const cliPluginDir = opt(['--plugin-dir'])
  if (cliPluginDir) pluginDirs.push(cliPluginDir)
  for (const d of String(process.env.CLAUDE_CODE_PLUGIN_DIRS || '').split(path.delimiter)) {
    if (d && !pluginDirs.includes(d)) pluginDirs.push(d)
  }
  const envPluginDir = process.env.ORCA_CLAUDE_HOOK_PLUGIN_DIR
  if (envPluginDir && !pluginDirs.includes(envPluginDir)) pluginDirs.push(envPluginDir)
  const jsonCandidates = [
    ...pluginDirs.map((d) => ({ file: path.join(d, 'hooks', 'hooks.json'), pluginRoot: d })),
    { file: path.join(claudeDir, 'settings.json'), pluginRoot: pluginDirs[0] || null },
    { file: path.join(homeDir, '.claude', 'settings.json'), pluginRoot: pluginDirs[0] || null }
  ]
  const seenCmds = new Set()
  let ranCount = 0
  const sources = []
  const results = []
  for (const { file: cfgPath, pluginRoot } of jsonCandidates) {
    if (!fs.existsSync(cfgPath)) continue
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
      const groups =
        cfg?.hooks?.[eventName] ||
        (eventName === 'StopFailure' ? cfg?.hooks?.Stop : null) ||
        []
      if (!Array.isArray(groups) || groups.length === 0) continue
      for (const grp of groups) {
        const list = Array.isArray(grp?.hooks) ? grp.hooks : [grp]
        for (const h of list) {
          if (h?.type !== 'command' || typeof h.command !== 'string' || !h.command.trim()) continue
          const cmdStr = pluginRoot ? h.command.replaceAll('${CLAUDE_PLUGIN_ROOT}', pluginRoot) : h.command
          const dedupKey = Array.isArray(h.args) ? `${cmdStr}\0${h.args.join('\0')}` : cmdStr
          if (seenCmds.has(dedupKey)) continue
          seenCmds.add(dedupKey)
          const r = spawnSync('/bin/sh', ['-c', cmdStr], {
            input: payload,
            encoding: 'utf8',
            timeout: 6000,
            env: { ...process.env, ORCA_HOOK_AGENT_PID: String(parentPid) }
          })
          ranCount++
          sources.push(path.basename(cfgPath))
          results.push({ status: r.status, stderr: (r.stderr || '').slice(0, 120) })
        }
      }
    } catch (err) {
      logEvent('hook_error', { eventName, file: cfgPath, error: String(err) })
    }
  }
  if (ranCount > 0) {
    logEvent('hook', { eventName, conversationId, ranCount, sources, results })
    return
  }
  const hookScript = [
    process.env.ORCA_AGENT_HOOK_ROOT && path.join(process.env.ORCA_AGENT_HOOK_ROOT, 'agent-hooks', 'claude-hook.sh'),
    path.join(homeDir, '.orca', 'agent-hooks', 'claude-hook.sh')
  ]
    .filter(Boolean)
    .find((p) => fs.existsSync(p))
  if (hookScript) {
    try {
      execFileSync('/bin/sh', [hookScript], {
        input: payload,
        env: { ...process.env, ORCA_HOOK_AGENT_PID: String(parentPid) },
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 6000
      })
      logEvent('hook', { eventName, conversationId, ranCount: 1, sources: ['claude-hook.sh'] })
      return
    } catch (err) {
      logEvent('hook_error', { eventName, error: String(err) })
    }
  }
  postDirectHook(eventName, payloadObj)
  logEvent('hook', { eventName, conversationId, ranCount: 1, sources: ['direct-http'] })
}

let initialPrompt = null
const valueFlags = new Set(['--resume', '-r', '--model', '--permission-mode', '--append-system-prompt', '--settings', '--plugin-dir', '--add-dir', '--effort', '--prefill'])
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--') {
    if (i + 1 < argv.length) initialPrompt = argv.slice(i + 1).join(' ')
    break
  }
  if (valueFlags.has(a)) {
    i++
    continue
  }
  if (a.startsWith('-')) continue
  initialPrompt = a
  break
}

let activeEditor = null
let activePromptFile = null

function openPromptEditor(mode = 'vim') {
  const tmpBase = path.join(runDir, 'tmp', 'claude')
  fs.mkdirSync(tmpBase, { recursive: true })
  const promptFile = path.join(tmpBase, `claude-prompt-${crypto.randomUUID()}.md`)
  fs.writeFileSync(promptFile, '', 'utf8')
  activePromptFile = promptFile
  const editorBin = mode === 'vim' ? (['/usr/bin/vim', '/usr/bin/nvim', '/usr/bin/vi'].find((p) => fs.existsSync(p)) || 'vim') : mode
  if (mode !== 'notepad') process.stdin.pause()
  const child = spawn(editorBin, [promptFile], { stdio: 'inherit' })
  child.on('error', (err) => {
    if (mode !== 'notepad') process.stdin.resume()
    logEvent('editor_error', { conversationId, editor: editorBin, error: String(err) })
  })
  activeEditor = child
  logEvent('editor_opened', { conversationId, editor: editorBin, editorPid: child.pid, promptFile })
  const limitWatch = setInterval(() => {
    const f = path.join(runDir, 'fire-limit')
    if (fs.existsSync(f)) {
      try { fs.unlinkSync(f) } catch {}
      const msg = "You've hit your limit · resets 8pm (UTC)"
      logEvent('editor_open_limit_fired', { conversationId })
      invokeClaudeHook('UserPromptSubmit', { prompt: 'HIT_LIMIT_EDITOR_OPEN' })
      setTimeout(() => {
        invokeClaudeHook('StopFailure', { error: 'rate_limit', error_details: msg, last_assistant_message: msg })
      }, 80)
    }
  }, 150)
  child.on('exit', (code, signal) => {
    clearInterval(limitWatch)
    activeEditor = null
    if (mode !== 'notepad') process.stdin.resume()
    let text = ''
    try {
      text = fs.readFileSync(promptFile, 'utf8').trim()
    } catch {}
    logEvent('editor_closed', { conversationId, editorPid: child.pid, promptFile, code, signal, text })
    if (text) {
      handlePrompt(text)
    } else {
      drawPrompt()
    }
  })
}

function drawPrompt() {
  process.stdout.write(`\nClaude stand-in (Account ${startup.account}, ${conversationId})\n> `)
}

const stopDelayMs = Number(process.env.CHECK_CLAUDE_STOP_DELAY_MS || 0)
let exiting = false
function gracefulExit(reason) {
  if (exiting) return
  exiting = true
  logEvent('stopping', { conversationId, reason, stopDelayMs })
  if (stopDelayMs > 0) {
    setTimeout(() => {
      logEvent('stopped', { conversationId, reason })
      process.exit(0)
    }, stopDelayMs)
  } else {
    logEvent('stopped', { conversationId, reason })
    process.exit(0)
  }
}

logEvent('start', { argv, conversationId, resumed: Boolean(resumedId), model: opt(['--model']) || null })
appendTranscript('system', `started account=${startup.account}`)
invokeClaudeHook('SessionStart', { source: resumedId ? 'resume' : 'startup' })
invokeClaudeHook('Stop')
drawPrompt()

function handlePrompt(raw) {
  const text = raw
    .replace(/\x1b\[200~/g, '')
    .replace(/\x1b\[201~/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')
    .replace(/\r/g, '')
    .trim()
  if (!text) return
  if (text === '/exit' || text === '/quit') {
    gracefulExit('exit_cmd')
    return
  }
  const edMatch = /^OPEN_EDITOR(?::([A-Za-z0-9._-]+))?/.exec(text)
  if (edMatch) {
    openPromptEditor(edMatch[1] || 'vim')
    return
  }
  if (text.includes('HIT_LIMIT')) {
    appendTranscript('user', text)
    logEvent('prompt_limit', { conversationId, text: text.slice(0, 200) })
    invokeClaudeHook('UserPromptSubmit', { prompt: text })
    setTimeout(() => {
      const msg = "You've hit your limit · resets 8pm (UTC)"
      process.stdout.write(`\n${msg}\n`)
      invokeClaudeHook('StopFailure', { error: 'rate_limit', error_details: msg, last_assistant_message: msg })
      drawPrompt()
    }, 100)
    return
  }
  if (text.includes('HOLD_BUSY')) {
    appendTranscript('user', text)
    logEvent('held_busy', { conversationId })
    invokeClaudeHook('UserPromptSubmit', { prompt: text })
    process.stdout.write(`\nWorking on Account ${startup.account} (holding busy)...\n`)
    return
  }
  appendTranscript('user', text)
  logEvent('prompt', { conversationId, resumed: Boolean(resumedId), text: text.slice(0, 200) })
  invokeClaudeHook('UserPromptSubmit', { prompt: text })
  setTimeout(() => {
    const reply = `Claude reply on Account ${startup.account} (${conversationId})`
    appendTranscript('assistant', reply)
    process.stdout.write(`\n${reply}\n`)
    invokeClaudeHook('Stop', { last_assistant_message: reply })
    drawPrompt()
  }, 120)
}

if (initialPrompt) {
  setTimeout(() => handlePrompt(initialPrompt), 250)
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  if (activeEditor) return
  buf += chunk
  let nl
  while ((nl = buf.search(/[\r\n]/)) >= 0) {
    const line = buf.slice(0, nl)
    buf = buf.slice(nl + 1)
    if (line.trim()) handlePrompt(line)
  }
})
process.stdin.on('end', () => gracefulExit('stdin_close'))
process.stdin.resume()
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => gracefulExit(sig.toLowerCase()))
}
