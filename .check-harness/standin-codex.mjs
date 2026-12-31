#!/usr/bin/env node
import crypto from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const isWin = process.platform === 'win32'
try {
  process.title = 'codex'
  if (process.platform === 'linux') fs.writeFileSync('/proc/self/comm', 'codex')
} catch {}

const argv = process.argv.slice(2)
if (argv.includes('--version') || argv.includes('-v') || argv.includes('-V')) {
  process.stdout.write('codex-cli 0.177.3\n')
  process.exit(0)
}
if (argv.includes('--help') || argv.includes('-h')) {
  process.stdout.write('Usage: codex [OPTIONS] [PROMPT]\n  --dangerously-bypass-approvals-and-sandbox\n  resume <ID>\n')
  process.exit(0)
}
if (argv[0] === 'features') {
  process.stdout.write('shell_snapshot true\n')
  process.exit(0)
}

const homeDir = isWin ? process.env.USERPROFILE || process.env.HOME || '' : process.env.HOME || ''
const codexHome = process.env.CODEX_HOME || path.join(homeDir, '.codex')
const runDir = process.env.CHECK_AGY_RUN_DIR || path.dirname(process.env.CHECK_CODEX_LOG || path.resolve(path.dirname(process.argv[1]), '..'))
const logPath = process.env.CHECK_CODEX_LOG || path.join(runDir, 'codex-events.jsonl')
const parentPid = Number(process.env.CHECK_AGENT_PID || process.pid)
const binDir = path.dirname(process.env.CHECK_AGENT_EXE || process.argv[1])
const credTool = path.join(binDir, 'cred-tool.exe')

function readStartupAccount() {
  try {
    const authPath = path.join(codexHome, 'auth.json')
    if (!fs.existsSync(authPath)) return { account: 'none', email: null, codexHome }
    const raw = JSON.parse(fs.readFileSync(authPath, 'utf8'))
    const acctId = raw?.tokens?.account_id || ''
    const idTok = raw?.tokens?.id_token || ''
    let email = null
    if (typeof idTok === 'string' && idTok.split('.').length === 3) {
      try {
        email = JSON.parse(Buffer.from(idTok.split('.')[1], 'base64url').toString('utf8')).email || null
      } catch {}
    }
    let account = 'unknown'
    if (acctId.includes('acct_fake_a') || acctId.includes('acct_a') || codexHome.includes('codex-acct-a')) account = 'A'
    else if (acctId.includes('acct_fake_b') || acctId.includes('acct_b') || codexHome.includes('codex-acct-b')) account = 'B'
    else if (acctId.includes('system')) account = 'System'
    return { account, email, codexHome }
  } catch {
    return { account: 'error', email: null, codexHome }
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
        codexHome: path.relative(runDir, startup.codexHome).replaceAll('\\', '/'),
        paneKey: process.env.ORCA_PANE_KEY || null,
        event,
        ...extra
      })}\n`
    )
  } catch {}
}

// Native chat app-server mode (Case E)
if (argv.includes('app-server')) {
  const send = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`)
  const threads = new Map()
  logEvent('app_server_start', { argv })
  const rl = readline.createInterface({ input: process.stdin, terminal: false })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const { id, method, params = {} } = msg
    if (method === 'initialize') {
      send({ id, result: { userAgent: 'codex-cli/0.177.3' } })
      return
    }
    if (method === 'initialized') return
    if (method === 'account/read') {
      send({
        id,
        result: {
          account: { type: 'chatgpt', email: startup.email || 'codex@example.invalid', planType: 'plus' },
          requiresOpenaiAuth: false
        }
      })
      return
    }
    if (method === 'model/list') {
      send({
        id,
        result: {
          data: [{ id: 'gpt-5.4', model: 'gpt-5.4', displayName: 'GPT-5.4', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'Medium' }] }]
        }
      })
      return
    }
    if (method === 'hooks/list') {
      send({ id, result: { hooks: [] } })
      return
    }
    if (method === 'thread/start') {
      const tid = crypto.randomUUID()
      threads.set(tid, { cwd: params.cwd || process.cwd() })
      logEvent('chat_thread_start', { threadId: tid })
      send({ method: 'thread/started', params: { thread: { id: tid } } })
      send({ id, result: { thread: { id: tid }, model: 'gpt-5.4', cwd: params.cwd || process.cwd() } })
      return
    }
    if (method === 'thread/resume') {
      const tid = params.threadId || crypto.randomUUID()
      threads.set(tid, { cwd: params.cwd || process.cwd() })
      logEvent('chat_thread_resume', { threadId: tid })
      send({ id, result: { thread: { id: tid }, model: 'gpt-5.4', cwd: params.cwd || process.cwd() } })
      return
    }
    if (method === 'turn/start') {
      const tid = params.threadId || [...threads.keys()][0] || crypto.randomUUID()
      const turnId = crypto.randomUUID()
      const itemId = `msg_${crypto.randomUUID().slice(0, 8)}`
      const promptText = Array.isArray(params.input)
        ? params.input.map((x) => x?.text || '').join('\n')
        : String(params.prompt || '')
      const reply = `Codex chat reply on Account ${startup.account} (${tid})`
      logEvent('chat_turn', { threadId: tid, turnId, prompt: promptText.slice(0, 200) })
      send({ id, result: { turn: { id: turnId, status: 'inProgress', items: [] } } })
      send({ method: 'turn/started', params: { threadId: tid, turn: { id: turnId, status: 'inProgress', items: [] } } })
      send({ method: 'item/started', params: { threadId: tid, turnId, item: { type: 'agentMessage', id: itemId, text: '' } } })
      send({ method: 'item/agentMessage/delta', params: { threadId: tid, turnId, itemId, delta: reply } })
      send({ method: 'item/completed', params: { threadId: tid, turnId, item: { type: 'agentMessage', id: itemId, text: reply, phase: 'final_answer' } } })
      send({
        method: 'turn/completed',
        params: {
          threadId: tid,
          turn: {
            id: turnId,
            status: 'completed',
            error: null,
            items: [{ type: 'agentMessage', id: itemId, text: reply, phase: 'final_answer' }]
          }
        }
      })
      return
    }
    if (id !== undefined) send({ id, result: {} })
  })
  rl.on('close', () => process.exit(0))
  process.on('SIGTERM', () => process.exit(0))
  await new Promise(() => {})
}

let resumedId = null
let initialPrompt = null
const resumeIdx = argv.indexOf('resume')
if (resumeIdx >= 0 && argv[resumeIdx + 1] && !argv[resumeIdx + 1].startsWith('-')) {
  resumedId = argv[resumeIdx + 1]
  for (let i = resumeIdx + 2; i < argv.length; i++) {
    if (!argv[i].startsWith('-')) {
      initialPrompt = argv[i]
      break
    }
  }
} else {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('-')) {
      if (['-m', '--model', '-c', '--config', '-C', '--cd', '-s', '--sandbox', '-a', '--ask-for-approval'].includes(a)) i++
      continue
    }
    initialPrompt = a
    break
  }
}

const conversationId = resumedId || crypto.randomUUID()
const cwd = process.cwd()

function rolloutPathFor(id) {
  const dir = path.join(codexHome, 'sessions', '2026', '12', '31')
  fs.mkdirSync(dir, { recursive: true })
  const existing = fs.readdirSync(dir).find((f) => f.endsWith(`-${id}.jsonl`))
  if (existing) return path.join(dir, existing)
  return path.join(dir, `rollout-2026-12-31T04-00-00-${id}.jsonl`)
}

const transcriptPath = rolloutPathFor(conversationId)

function appendRolloutRaw(obj) {
  try {
    if (!fs.existsSync(transcriptPath)) {
      fs.writeFileSync(
        transcriptPath,
        `${JSON.stringify({ type: 'session_meta', payload: { id: conversationId, cwd, timestamp: new Date().toISOString() } })}\n`
      )
    }
    fs.appendFileSync(transcriptPath, `${JSON.stringify(obj)}\n`)
  } catch {}
}

function appendRollout(role, text) {
  appendRolloutRaw({
    timestamp: new Date().toISOString(),
    type: 'response_item',
    payload: { role, content: [{ type: 'input_text', text }] }
  })
}

function invokeCodexHook(eventName, extra = {}) {
  const payload = JSON.stringify({
    hook_event_name: eventName,
    session_id: conversationId,
    transcript_path: transcriptPath,
    cwd,
    model: 'gpt-5.4',
    ...extra
  })
  if (isWin) {
    const candidates = [path.join(codexHome, 'hooks.json'), path.join(homeDir, '.codex', 'hooks.json')]
    const hooksFile = candidates.find((p) => fs.existsSync(p))
    if (hooksFile) {
      try {
        const cfg = JSON.parse(fs.readFileSync(hooksFile, 'utf8'))
        const groups = cfg?.hooks?.[eventName] || []
        for (const grp of groups) {
          const list = Array.isArray(grp?.hooks) ? grp.hooks : [grp]
          for (const h of list) {
            if (h?.type === 'command' && typeof h.command === 'string' && h.command.trim()) {
              const cmd = h.command.trim()
              const args = !cmd.includes(' ') && /\.cmd$/i.test(cmd) ? ['/d', '/c', cmd.replaceAll('/', '\\')] : ['/d', '/s', '/c', cmd]
              spawnSync(process.env.ComSpec || 'cmd.exe', args, {
                input: payload,
                encoding: 'utf8',
                timeout: 6000,
                env: { ...process.env, ORCA_HOOK_AGENT_PID: String(parentPid) }
              })
            }
          }
        }
        logEvent('hook', { eventName, conversationId })
        return
      } catch (err) {
        logEvent('hook_error', { eventName, error: String(err) })
        return
      }
    }
  }
  const hookFile = isWin ? 'codex-hook.cmd' : 'codex-hook.sh'
  const candidates = [
    process.env.ORCA_AGENT_HOOK_ROOT && path.join(process.env.ORCA_AGENT_HOOK_ROOT, 'agent-hooks', hookFile),
    path.join(homeDir, '.orca', 'agent-hooks', hookFile)
  ].filter(Boolean)
  const hookScript = candidates.find((p) => fs.existsSync(p))
  if (!hookScript) {
    logEvent('hook_missing', { eventName })
    return
  }
  try {
    if (isWin) {
      execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', hookScript], {
        input: payload,
        env: process.env,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 6000
      })
    } else {
      execFileSync('/bin/sh', [hookScript], {
        input: payload,
        env: process.env,
        stdio: ['pipe', 'ignore', 'ignore'],
        timeout: 6000
      })
    }
    logEvent('hook', { eventName, conversationId })
  } catch (err) {
    logEvent('hook_error', { eventName, error: String(err) })
  }
}

let lockProc = null
if (isWin && fs.existsSync(credTool)) {
  const lockPath = path.join(codexHome, 'thread-writer-locks', `${conversationId}.lock`)
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  lockProc = spawn(credTool, ['holdlock', lockPath], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true })
}
function releaseLock() {
  if (!lockProc) return
  try { lockProc.stdin.end('\n') } catch {}
  try { lockProc.kill() } catch {}
  lockProc = null
}

let activeEditor = null

function openPromptEditor(mode = 'vim') {
  const edDir = path.join(runDir, 'tmp', 'editor')
  fs.mkdirSync(edDir, { recursive: true })
  const tag = crypto.randomBytes(3).toString('hex')
  const promptFile = path.join(edDir, `.tmp${tag}.md`)
  fs.writeFileSync(promptFile, '', 'utf8')
  let editorBin = mode
  if (mode === 'vim') editorBin = isWin ? 'vim.exe' : (['/usr/bin/vim', '/usr/bin/nvim', '/usr/bin/vi'].find((p) => fs.existsSync(p)) || 'vim')
  else if (mode === 'notepad') editorBin = 'C:\\Windows\\System32\\notepad.exe'
  if (mode !== 'notepad') process.stdin.pause()
  const child = spawn(editorBin, [promptFile], {
    stdio: mode === 'notepad' ? 'ignore' : 'inherit',
    windowsHide: false
  })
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
      const turnId = crypto.randomUUID()
      const resetsSec = Math.floor(Date.now() / 1000) + 7200
      appendRolloutRaw({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: turnId }
      })
      appendRolloutRaw({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          rate_limits: {
            plan_type: 'plus',
            primary: { used_percent: 100, window_minutes: 300, resets_at: resetsSec },
            secondary: { used_percent: 20, window_minutes: 10080, resets_at: resetsSec + 86400 }
          }
        }
      })
      appendRolloutRaw({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: {
          type: 'task_complete',
          turn_id: turnId,
          error: { codex_error_info: 'usage_limit_exceeded', message: "You've hit your usage limit. Try again later." }
        }
      })
      logEvent('editor_open_limit_fired', { conversationId, turnId })
      invokeCodexHook('UserPromptSubmit', { prompt: 'HIT_LIMIT_EDITOR_OPEN', turn_id: turnId })
      setTimeout(() => {
        invokeCodexHook('Stop', { turn_id: turnId, last_assistant_message: "You've hit your usage limit. Try again later." })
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
    if (text) handlePrompt(text)
    else drawPrompt()
  })
}

function drawPrompt() {
  process.stdout.write(`\nCodex stand-in (Account ${startup.account}, ${conversationId})\n> `)
}

logEvent('start', { argv, conversationId, resumed: Boolean(resumedId) })
appendRollout('system', `started account=${startup.account}`)
invokeCodexHook('SessionStart', { source: resumedId ? 'resume' : 'startup' })
invokeCodexHook('Stop')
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
    releaseLock()
    logEvent('exit_cmd', { conversationId })
    process.exit(0)
  }
  const edMatch = /^OPEN_EDITOR(?::([A-Za-z0-9._-]+))?/.exec(text)
  if (edMatch) {
    openPromptEditor(edMatch[1] || 'vim')
    return
  }
  if (text.includes('HIT_LIMIT')) {
    const turnId = crypto.randomUUID()
    const resetsSec = Math.floor(Date.now() / 1000) + 7200
    appendRollout('user', text)
    appendRolloutRaw({
      timestamp: new Date().toISOString(),
      type: 'event_msg',
      payload: { type: 'task_started', turn_id: turnId }
    })
    appendRolloutRaw({
      timestamp: new Date().toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          plan_type: 'plus',
          primary: { used_percent: 100, window_minutes: 300, resets_at: resetsSec },
          secondary: { used_percent: 20, window_minutes: 10080, resets_at: resetsSec + 86400 }
        }
      }
    })
    appendRolloutRaw({
      timestamp: new Date().toISOString(),
      type: 'event_msg',
      payload: {
        type: 'task_complete',
        turn_id: turnId,
        error: {
          codex_error_info: 'usage_limit_exceeded',
          message: "You've hit your usage limit. Try again later."
        }
      }
    })
    logEvent('prompt_limit', { conversationId, turnId, text: text.slice(0, 200) })
    invokeCodexHook('UserPromptSubmit', { prompt: text, turn_id: turnId })
    setTimeout(() => {
      process.stdout.write("\nYou've hit your usage limit. Try again later.\n")
      invokeCodexHook('Stop', { turn_id: turnId, last_assistant_message: "You've hit your usage limit. Try again later." })
      drawPrompt()
    }, 100)
    return
  }
  appendRollout('user', text)
  logEvent('prompt', { conversationId, resumed: Boolean(resumedId), text: text.slice(0, 200) })
  invokeCodexHook('UserPromptSubmit', { prompt: text })
  setTimeout(() => {
    const reply = `Codex reply on Account ${startup.account} (${conversationId})`
    appendRollout('assistant', reply)
    process.stdout.write(`\n${reply}\n`)
    invokeCodexHook('Stop', { last_assistant_message: reply })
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
process.stdin.on('end', () => {
  releaseLock()
  logEvent('stdin_close', { conversationId })
  process.exit(0)
})
process.stdin.resume()
process.on('exit', () => releaseLock())
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    releaseLock()
    logEvent(sig.toLowerCase(), { conversationId })
    process.exit(0)
  })
}
