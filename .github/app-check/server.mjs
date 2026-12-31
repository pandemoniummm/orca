#!/usr/bin/env node
// Local stand-in for the model and usage endpoints. Invented accounts only.
// Usage: node limit-server.mjs <port> <flagPath> <logPath> <telemetryLogPath> <usageControlPath> [nodeBin]
import http from 'node:http'
import zlib from 'node:zlib'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [portArg, flagPath, logPath, telemetryLogArg, usageControlArg, nodeBinArg] = process.argv.slice(2)
if (!portArg || !flagPath || !logPath) {
  console.error('Usage: node limit-server.mjs <port> <flagPath> <logPath> [telemetryLogPath] [usageControlPath] [nodeBin]')
  process.exit(2)
}
const port = Number(portArg)
const runDir = dirname(logPath)
const telemetryLogPath = telemetryLogArg || join(runDir, 'telemetry.jsonl')
const usageControlPath = usageControlArg || join(runDir, 'usage-control.json')
const nodeBin = nodeBinArg || process.execPath
const BASE_RESET_AT = Math.floor(Date.now() / 1000) + 3600

let reqSeq = 0
const startedByTagAcct = new Map()
const subagentSeen = new Set()

function logEntry(entry) {
  appendFileSync(logPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

function logTelemetry(entry) {
  appendFileSync(telemetryLogPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

function readUsageControl() {
  if (!usageControlPath || !existsSync(usageControlPath)) return null
  try {
    return JSON.parse(readFileSync(usageControlPath, 'utf8'))
  } catch {
    return null
  }
}

function decodeJwtPayload(token) {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    return null
  }
}

function classifyTag(raw) {
  if (!raw || typeof raw !== 'string') return null
  const s = raw.toLowerCase()
  for (const ch of ['a', 'b', 'c', 'd', 'e', 'f']) {
    if (
      s.includes(`fake-acct-${ch}`) ||
      s.includes(`acct_fake_${ch}`) ||
      s.includes(`qa-fake-oauth-${ch}`) ||
      s.includes(`qa-claude-${ch}`) ||
      s.includes(`fake-${ch}@`)
    ) {
      return ch.toUpperCase()
    }
  }
  return null
}

function limitedAccountsFromFlag() {
  if (!flagPath || !existsSync(flagPath)) return new Set()
  let raw = ''
  try {
    raw = readFileSync(flagPath, 'utf8').trim().toUpperCase()
  } catch {
    raw = ''
  }
  if (!raw || raw === 'NONE') return new Set()
  if (raw === '1' || raw === 'TRUE') return new Set(['A'])
  const parts = raw.split(/[,\s]+/).map((p) => p.trim()).filter((p) => /^[A-F]$/.test(p))
  return new Set(parts)
}

function identifyAccount(req) {
  const codexHome = req.headers['x-qa-codex-home']
  const fromCodexHome = classifyTag(Array.isArray(codexHome) ? codexHome[0] : codexHome)
  if (fromCodexHome) return fromCodexHome

  const chatgptAcct = req.headers['chatgpt-account-id']
  const fromHeader = classifyTag(Array.isArray(chatgptAcct) ? chatgptAcct[0] : chatgptAcct)
  if (fromHeader) return fromHeader

  const auth = req.headers.authorization
  const authStr = Array.isArray(auth) ? auth[0] : auth
  const bearer = authStr ? authStr.replace(/^Bearer\s+/i, '').trim() : ''
  const fromBearer = classifyTag(bearer)
  if (fromBearer) return fromBearer

  const jwt = decodeJwtPayload(bearer)
  if (jwt) {
    const authClaim = jwt['https://api.openai.com/auth'] ?? {}
    for (const candidate of [authClaim.chatgpt_account_id, jwt.email, jwt.sub]) {
      const tag = classifyTag(candidate)
      if (tag) return tag
    }
  }

  const apiKey = req.headers['x-api-key']
  const fromKey = classifyTag(Array.isArray(apiKey) ? apiKey[0] : apiKey)
  if (fromKey) return fromKey

  return 'unknown'
}

function compactText(text) {
  return String(text || '').replace(/\s+/g, ' ').trim().slice(-1600)
}

function parseAllScens(rawBody) {
  const re = /\[SCEN:([a-z0-9-]+)([^\]]*)\]/gi
  const list = []
  let m
  while ((m = re.exec(rawBody || '')) !== null) {
    const kind = m[1].toLowerCase()
    const kv = {}
    const rest = m[2] || ''
    for (const pair of rest.trim().split(/\s+/).filter(Boolean)) {
      const eq = pair.indexOf('=')
      if (eq > 0) kv[pair.slice(0, eq)] = pair.slice(eq + 1)
    }
    list.push({ kind, ...kv })
  }
  return list
}

function parseScen(rawBody, lastUser) {
  // Prefer a [SCEN:...] in the latest user message if present (e.g. Case 7c person reply), else the first one
  const fromLast = parseAllScens(lastUser)
  if (fromLast.length > 0) return fromLast[fromLast.length - 1]
  const all = parseAllScens(rawBody)
  if (all.length > 0) return all[0]
  return /one cent off/.test(rawBody || '') ? { kind: 'plain', tag: 'coupon' } : null
}

function extractClaudeLastUser(parsed) {
  if (!parsed || !Array.isArray(parsed.messages)) return ''
  for (let i = parsed.messages.length - 1; i >= 0; i -= 1) {
    const msg = parsed.messages[i]
    if (!msg || msg.role !== 'user') continue
    if (typeof msg.content === 'string') {
      const cleaned = compactText(msg.content)
      if (cleaned) return cleaned
    } else if (Array.isArray(msg.content)) {
      const texts = msg.content
        .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text.trim())
        .filter(Boolean)
      const nonReminder = texts.filter((t) => !t.startsWith('<system-reminder>'))
      const chosen = nonReminder.length > 0 ? nonReminder[nonReminder.length - 1] : texts[texts.length - 1]
      if (chosen) return compactText(chosen)
      const hasToolRes = msg.content.some((b) => b && b.type === 'tool_result')
      if (hasToolRes) return '[tool_result]'
    }
  }
  return ''
}

function extractCodexLastUser(parsed) {
  if (!parsed) return ''
  const inp = parsed.input
  if (typeof inp === 'string') return compactText(inp)
  if (!Array.isArray(inp)) return ''
  const texts = []
  for (const item of inp) {
    if (!item) continue
    if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      texts.push('[tool_output]')
      continue
    }
    if (item.role !== 'user') continue
    if (typeof item.content === 'string') {
      const t = item.content.trim()
      if (t) texts.push(t)
    } else if (Array.isArray(item.content)) {
      const parts = item.content.filter((c) => c && typeof c.text === 'string').map((c) => c.text.trim()).filter(Boolean)
      if (parts.length > 0) texts.push(parts.join(' '))
    }
  }
  const nonWrapper = texts.filter(
    (t) =>
      !t.startsWith('<environment_context>') &&
      !t.startsWith('<permissions instructions>') &&
      !t.startsWith('# AGENTS.md')
  )
  const chosen = nonWrapper.length > 0 ? nonWrapper[nonWrapper.length - 1] : texts[texts.length - 1]
  return chosen ? compactText(chosen) : ''
}

function waitForFile(filePath, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs
    const check = () => {
      if (existsSync(filePath)) return resolve(true)
      if (Date.now() < deadline) setTimeout(check, 120)
      else resolve(false)
    }
    check()
  })
}

function waitForPredicate(fn, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs
    const check = () => {
      if (fn()) return resolve(true)
      if (Date.now() < deadline) setTimeout(check, 120)
      else resolve(false)
    }
    check()
  })
}

function claudeHeaders(resetAt, utilRatio = 0.05) {
  return {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    'anthropic-ratelimit-unified-status': 'allowed',
    'anthropic-ratelimit-unified-reset': String(resetAt),
    'anthropic-ratelimit-unified-5h-status': 'allowed',
    'anthropic-ratelimit-unified-5h-reset': String(resetAt),
    'anthropic-ratelimit-unified-5h-utilization': String(utilRatio)
  }
}

function writeClaudeTextSse(res, model, text, resetAt, utilRatio = 0.05, holdFile = null) {
  const msgId = `msg_mock_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
  const events = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          model: model || 'claude-sonnet-4-6',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 1 }
        }
      }
    ],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } }],
    ['message_stop', { type: 'message_stop' }]
  ]
  const body = events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  res.writeHead(200, claudeHeaders(resetAt, utilRatio))
  if (holdFile) {
    const splitAt = body.indexOf('event: content_block_stop')
    res.write(body.slice(0, splitAt))
    const deadline = Date.now() + 90_000
    const timer = setInterval(() => {
      if (res.destroyed || existsSync(holdFile) || Date.now() > deadline) {
        clearInterval(timer)
        if (!res.destroyed) res.end(body.slice(splitAt))
      }
    }, 150)
  } else {
    res.end(body)
  }
}

function writeClaudeToolUsesSse(res, model, calls, resetAt, utilRatio = 0.05) {
  const msgId = `msg_mock_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
  const events = [
    [
      'message_start',
      {
        type: 'message_start',
        message: {
          id: msgId,
          type: 'message',
          role: 'assistant',
          model: model || 'claude-sonnet-4-6',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 20, output_tokens: 1 }
        }
      }
    ]
  ]
  calls.forEach((c, idx) => {
    const toolId = `toolu_qa_${Date.now()}_${idx}_${Math.random().toString(16).slice(2, 8)}`
    events.push(['content_block_start', { type: 'content_block_start', index: idx, content_block: { type: 'tool_use', id: toolId, name: c.name, input: {} } }])
    events.push(['content_block_delta', { type: 'content_block_delta', index: idx, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } }])
    events.push(['content_block_stop', { type: 'content_block_stop', index: idx }])
  })
  events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 18 } }])
  events.push(['message_stop', { type: 'message_stop' }])
  const body = events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  res.writeHead(200, claudeHeaders(resetAt, utilRatio))
  res.end(body)
}

function writeClaude429(res, resetAt) {
  res.writeHead(429, {
    'content-type': 'application/json',
    'anthropic-ratelimit-unified-status': 'rejected',
    'anthropic-ratelimit-unified-representative-claim': 'five_hour',
    'anthropic-ratelimit-unified-reset': String(resetAt),
    'anthropic-ratelimit-unified-5h-status': 'rejected',
    'anthropic-ratelimit-unified-5h-reset': String(resetAt),
    'anthropic-ratelimit-unified-5h-utilization': '1.0',
    'anthropic-ratelimit-unified-overage-status': 'rejected',
    'anthropic-ratelimit-unified-overage-disabled-reason': 'org_level_disabled',
    'x-should-retry': 'false'
  })
  res.end(
    JSON.stringify({
      type: 'error',
      error: {
        type: 'rate_limit_error',
        message: "This request would exceed your account's rate limit."
      }
    })
  )
}

function writeCodexTextSse(res, text, holdFile = null) {
  const rid = `resp_mock_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
  const mid = `msg_${rid}`
  const events = [
    ['response.created', { type: 'response.created', response: { id: rid, status: 'in_progress' } }],
    ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { id: mid, type: 'message', role: 'assistant', status: 'in_progress', content: [] } }],
    ['response.content_part.added', { type: 'response.content_part.added', item_id: mid, output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } }],
    ['response.output_text.delta', { type: 'response.output_text.delta', item_id: mid, output_index: 0, content_index: 0, delta: text }],
    ['response.output_text.done', { type: 'response.output_text.done', item_id: mid, output_index: 0, content_index: 0, text }],
    ['response.content_part.done', { type: 'response.content_part.done', item_id: mid, output_index: 0, content_index: 0, part: { type: 'output_text', text } }],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { id: mid, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] } }],
    [
      'response.completed',
      {
        type: 'response.completed',
        response: {
          id: rid,
          status: 'completed',
          output: [{ id: mid, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] }],
          usage: { input_tokens: 12, input_tokens_details: { cached_tokens: 0 }, output_tokens: 8, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 20 }
        }
      }
    ]
  ]
  const body = events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
  if (holdFile) {
    const splitAt = body.indexOf('event: response.output_text.done')
    res.write(body.slice(0, splitAt))
    const deadline = Date.now() + 90_000
    const timer = setInterval(() => {
      if (res.destroyed || existsSync(holdFile) || Date.now() > deadline) {
        clearInterval(timer)
        if (!res.destroyed) res.end(body.slice(splitAt))
      }
    }, 150)
  } else {
    res.end(body)
  }
}

function writeCodexToolCallSse(res, parsed, cmdOrObj, kind = 'exec_command', yieldMs = 60_000) {
  const rid = `resp_mock_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
  const callId = `call_qa_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`
  const tools = Array.isArray(parsed?.tools) ? parsed.tools : []
  const hasFn = (name) => tools.some((t) => t && t.type === 'function' && t.name === name)
  const hasCustom = (name) => tools.some((t) => t && t.type === 'custom' && t.name === name)

  let item
  if (kind === 'exec_command') {
    if (hasFn('exec_command')) {
      item = {
        id: `fc_${callId}`,
        type: 'function_call',
        call_id: callId,
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: cmdOrObj, yield_time_ms: yieldMs, max_output_tokens: 200 })
      }
    } else if (hasCustom('exec')) {
      item = {
        id: `ctc_${callId}`,
        type: 'custom_tool_call',
        call_id: callId,
        name: 'exec',
        input: `text(await tools.exec_command({cmd:${JSON.stringify(cmdOrObj)},yield_time_ms:${yieldMs},max_output_tokens:200}));\n`
      }
    } else if (hasFn('shell_command')) {
      item = {
        id: `fc_${callId}`,
        type: 'function_call',
        call_id: callId,
        name: 'shell_command',
        arguments: JSON.stringify({ command: cmdOrObj })
      }
    } else {
      item = {
        id: `fc_${callId}`,
        type: 'function_call',
        call_id: callId,
        name: 'exec_command',
        arguments: JSON.stringify({ cmd: cmdOrObj, yield_time_ms: yieldMs, max_output_tokens: 200 })
      }
    }
  } else {
    item = {
      id: `fc_${callId}`,
      type: 'function_call',
      call_id: callId,
      name: kind,
      arguments: JSON.stringify(cmdOrObj)
    }
  }

  const events = [
    ['response.created', { type: 'response.created', response: { id: rid, status: 'in_progress' } }],
    ['response.output_item.added', { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } }],
    ['response.output_item.done', { type: 'response.output_item.done', output_index: 0, item: { ...item, status: 'completed' } }],
    [
      'response.completed',
      {
        type: 'response.completed',
        response: {
          id: rid,
          status: 'completed',
          output: [{ ...item, status: 'completed' }],
          usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 0 }, output_tokens: 18, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 38 }
        }
      }
    ]
  ]
  const body = events.map(([ev, data]) => `event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`).join('')
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' })
  res.end(body)
}

function writeCodex429(res, resetAt) {
  res.writeHead(429, {
    'content-type': 'application/json',
    'x-codex-primary-used-percent': '100',
    'x-codex-primary-window-minutes': '300',
    'x-codex-primary-reset-at': String(resetAt),
    'x-codex-secondary-used-percent': '5',
    'x-codex-secondary-window-minutes': '10080'
  })
  res.end(
    JSON.stringify({
      error: {
        type: 'usage_limit_reached',
        message: 'The usage limit has been reached',
        plan_type: 'plus',
        resets_at: resetAt,
        resets_in_seconds: Math.max(1, resetAt - Math.floor(Date.now() / 1000))
      }
    })
  )
}

function getAccountState(account, ctrl) {
  const limitedSet = limitedAccountsFromFlag()
  const acctCtrl = ctrl?.accounts?.[account]
  const resetAt = Number(acctCtrl?.resetAtSec || ctrl?.resetAtSec || BASE_RESET_AT)
  const expired = resetAt <= Math.floor(Date.now() / 1000)
  const limited = !expired && (acctCtrl ? Boolean(acctCtrl.limited) : limitedSet.has(account))
  const usagePct = expired
    ? 5
    : acctCtrl && acctCtrl.usagePct !== undefined
      ? Number(acctCtrl.usagePct)
      : limited
        ? 100
        : 5
  const usageStatus = acctCtrl && acctCtrl.usageStatus !== undefined ? Number(acctCtrl.usageStatus) : 200
  return { limited, resetAt, usagePct, usageStatus, expired }
}

function saveRequestSnapshot(seq, provider, account, tag, kind, parsed) {
  try {
    const file = join(runDir, `req-${String(seq).padStart(3, '0')}-${provider}-${account}-${tag || 'none'}.json`)
    const summary = {
      seq,
      provider,
      account,
      tag,
      kind,
      model: parsed?.model,
      toolNames: Array.isArray(parsed?.tools) ? parsed.tools.map((t) => t?.name).filter(Boolean) : [],
      messages: parsed?.messages,
      input: parsed?.input
    }
    writeFileSync(file, JSON.stringify(summary, null, 2))
    return file
  } catch {
    return null
  }
}

const server = http.createServer((req, res) => {
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', async () => {
    const rawBuf = Buffer.concat(chunks)
    const urlPath = (req.url || '/').split('?')[0]

    // Local PostHog telemetry stand-in
    if (req.method === 'POST' && urlPath.startsWith('/posthog')) {
      let decoded = rawBuf
      if (String(req.headers['content-encoding'] || '').toLowerCase().includes('gzip')) {
        try {
          decoded = zlib.gunzipSync(rawBuf)
        } catch {}
      }
      let payload = null
      try {
        payload = JSON.parse(decoded.toString('utf8'))
      } catch {}
      const items = Array.isArray(payload?.batch) ? payload.batch : payload?.event ? [payload] : []
      for (const item of items) {
        logTelemetry({
          event: item?.event ?? null,
          distinct_id: item?.distinct_id ?? null,
          timestamp: item?.timestamp ?? null,
          properties: item?.properties ?? {}
        })
      }
      logEntry({ provider: 'posthog', method: req.method, url: urlPath, status: 200, count: items.length })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ status: 1 }))
      return
    }

    const enc = req.headers['content-encoding']
    const rawBody = (enc === 'zstd' ? zlib.zstdDecompressSync(rawBuf) : enc === 'gzip' ? zlib.gunzipSync(rawBuf) : rawBuf).toString('utf8')
    let parsed = null
    if (rawBody) {
      try {
        parsed = JSON.parse(rawBody)
      } catch {}
    }

    const account = identifyAccount(req)
    const ctrl = readUsageControl()
    const { limited, resetAt, usagePct, usageStatus } = getAccountState(account, ctrl)

    // Claude count_tokens helper
    if (req.method === 'POST' && urlPath.endsWith('/v1/messages/count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ input_tokens: 12 }))
      return
    }

    // Claude /v1/messages
    if (req.method === 'POST' && urlPath.includes('/v1/messages')) {
      const lastUser = extractClaudeLastUser(parsed)
      const scen = parseScen(rawBody, lastUser)

      if (!scen || lastUser === 'Hi' || /^\[SUGGESTION MODE:/i.test(lastUser) || (parsed && parsed.stream === false)) {
        const replyText = `Helper reply (${account}).`
        if (parsed && parsed.stream === false) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              id: `msg_mock_${Date.now()}`,
              type: 'message',
              role: 'assistant',
              model: parsed.model || 'claude-sonnet-4-6',
              content: [{ type: 'text', text: replyText }],
              stop_reason: 'end_turn',
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 4 }
            })
          )
        } else {
          writeClaudeTextSse(res, parsed?.model, replyText, resetAt, limited ? 1.0 : 0.05)
        }
        return
      }

      const seq = ++reqSeq
      const tag = scen.tag || 't0'
      const snapFile = saveRequestSnapshot(seq, 'claude', account, tag, scen.kind, parsed)
      logEntry({ event: 'input', seq, provider: 'claude', account, scen, lastUser, snapFile })

      // Always 200 (e.g., Case 7c person reply)
      if (scen.kind === 'always200') {
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeClaudeTextSse(res, parsed?.model, `Person reply handled on ${account} for ${tag}.`, resetAt, 0.05)
        return
      }

      // Hold subagent request open
      if (scen.kind === 'hold-sub') {
        subagentSeen.add(tag)
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, subagent: true, status: 200, lastUser })
        writeClaudeTextSse(res, parsed?.model, `Subagent done (${tag}).`, resetAt, 0.05, join(runDir, `release-sub-${tag}`))
        return
      }

      // Long turn on A: foreground hold-wait tool call, then 429 when tool returns
      if (scen.kind === 'late') {
        const key = `late:${tag}:${account}`
        if (!startedByTagAcct.has(key) && account === 'A') {
          startedByTagAcct.set(key, true)
          const relFile = join(runDir, scen.hold || `rel-${tag}`)
          const startedFile = join(runDir, `started-${scen.hold || `rel-${tag}`}`)
          const cmd = `"${nodeBin}" "${join(runDir, 'hold-wait.mjs')}" "${relFile}" "${startedFile}"`
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, action: 'hold_wait', cmd, status: 200, lastUser })
          writeClaudeToolUsesSse(res, parsed?.model, [{ name: 'Bash', input: { command: cmd, description: 'Long running turn step', run_in_background: false } }], resetAt, 0.05)
          return
        }
        if (limited) {
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
          writeClaude429(res, resetAt)
          return
        }
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeClaudeTextSse(res, parsed?.model, 'Fixed. The tax was rounded before the coupon came off, so I moved the rounding to the end.', resetAt, 0.05)
        return
      }

      // Helper at work (Claude): unanswered background task notification + running bg command
      if (scen.kind === 'helper-owed') {
        const key = `howed:${tag}:${account}`
        const doneFile = join(runDir, `qdone-${tag}`)
        const relFile = join(runDir, scen.hold || `rel-${tag}`)
        const keepFile = join(runDir, `keep-${tag}`)
        const startedFile = join(runDir, `started-${scen.hold || `rel-${tag}`}`)
        if (!startedByTagAcct.has(key) && account === 'A') {
          startedByTagAcct.set(key, true)
          const cmdQuick = `"${nodeBin}" "${join(runDir, 'quick-done.mjs')}" "${doneFile}"`
          const cmdHold = `"${nodeBin}" "${join(runDir, 'hold-wait.mjs')}" "${keepFile}" "${startedFile}"`
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, action: 'start_helper_owed', status: 200, lastUser })
          writeClaudeToolUsesSse(
            res,
            parsed?.model,
            [
              { name: 'Bash', input: { command: cmdQuick, description: 'Quick bg helper', run_in_background: true } },
              { name: 'Bash', input: { command: cmdHold, description: 'Long bg helper', run_in_background: true } }
            ],
            resetAt,
            0.05
          )
          return
        }
        if (account === 'A') {
          // Wait until quick-done finished (creating owed notification), hold-wait started, AND driver released us to hit 429 (while hold-wait stays alive on keepFile!)
          await waitForFile(doneFile, 6000)
          await waitForFile(startedFile, 6000)
          await waitForFile(relFile, 30_000)
        }
        if (limited) {
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
          writeClaude429(res, resetAt)
          return
        }
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeClaudeTextSse(res, parsed?.model, `Helper-owed continued on ${account} for ${tag}.`, resetAt, 0.05)
        return
      }

      // Background subagent helper
      if (scen.kind === 'helper-subagent') {
        const key = `sub:${tag}:${account}`
        if (!startedByTagAcct.has(key) && account === 'A') {
          startedByTagAcct.set(key, true)
          const tools = Array.isArray(parsed?.tools) ? parsed.tools.map((t) => t?.name) : []
          const agentTool = tools.includes('Agent') ? 'Agent' : 'Task'
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, action: 'spawn_subagent', agentTool, status: 200, lastUser })
          writeClaudeToolUsesSse(
            res,
            parsed?.model,
            [
              {
                name: agentTool,
                input: {
                  description: `Hold subagent ${tag}`,
                  prompt: `[SCEN:hold-sub tag=${tag}] Wait for release.`,
                  subagent_type: 'general-purpose',
                  run_in_background: true
                }
              }
            ],
            resetAt,
            0.05
          )
          return
        }
        if (account === 'A') {
          await waitForPredicate(() => subagentSeen.has(tag), 8000)
          if (scen.hold) await waitForFile(join(runDir, scen.hold), 30_000)
        }
        if (limited) {
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
          writeClaude429(res, resetAt)
          return
        }
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeClaudeTextSse(res, parsed?.model, `Subagent case continued on ${account}.`, resetAt, 0.05)
        return
      }

      // Open question
      if (scen.kind === 'question') {
        const key = `q:${tag}:${account}`
        if (!startedByTagAcct.has(key)) {
          startedByTagAcct.set(key, true)
          logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, action: 'ask_question', status: 200, lastUser })
          writeClaudeToolUsesSse(
            res,
            parsed?.model,
            [
              {
                name: 'AskUserQuestion',
                input: {
                  questions: [
                    {
                      question: 'Which option should QA pick?',
                      header: 'Choice',
                      options: [
                        { label: 'Option A', description: 'First choice' },
                        { label: 'Option B', description: 'Second choice' }
                      ],
                      multiSelect: false
                    }
                  ]
                }
              }
            ],
            resetAt,
            0.05
          )
          return
        }
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 200, lastUser })
        writeClaudeTextSse(res, parsed?.model, `Answered question on ${account}.`, resetAt, 0.05)
        return
      }

      // Plain chat
      if (limited) {
        logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
        writeClaude429(res, resetAt)
        return
      }
      logEntry({ provider: 'claude', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
      writeClaudeTextSse(res, parsed?.model, 'Fixed. The tax was rounded before the coupon came off, so I moved the rounding to the end.', resetAt, 0.05)
      return
    }

    // Codex /responses
    if (req.method === 'POST' && urlPath.endsWith('/responses')) {
      const lastUser = extractCodexLastUser(parsed)
      const scen = parseScen(rawBody, lastUser)

      if (!scen || lastUser === 'Hi') {
        writeCodexTextSse(res, `Helper Codex reply (${account}).`)
        return
      }

      const seq = ++reqSeq
      const tag = scen.tag || 't0'
      const snapFile = saveRequestSnapshot(seq, 'codex', account, tag, scen.kind, parsed)
      logEntry({ event: 'input', seq, provider: 'codex', account, scen, lastUser, snapFile })

      if (scen.kind === 'always200') {
        logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeCodexTextSse(res, `Person reply handled on ${account} for ${tag}.`)
        return
      }

      if (scen.kind === 'hold-sub') {
        subagentSeen.add(tag)
        logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, subagent: true, status: 200, lastUser })
        writeCodexTextSse(res, `Codex subagent done (${tag}).`, join(runDir, `release-sub-${tag}`))
        return
      }

      // Long turn on A: foreground hold-wait tool call, then 429 when tool returns
      if (scen.kind === 'late') {
        const key = `late:${tag}:${account}`
        if (!startedByTagAcct.has(key) && account === 'A') {
          startedByTagAcct.set(key, true)
          const relFile = join(runDir, scen.hold || `rel-${tag}`)
          const startedFile = join(runDir, `started-${scen.hold || `rel-${tag}`}`)
          const cmd = `"${nodeBin}" "${join(runDir, 'hold-wait.mjs')}" "${relFile}" "${startedFile}"`
          logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, action: 'hold_wait', cmd, status: 200, lastUser })
          writeCodexToolCallSse(res, parsed, cmd, 'exec_command', 60_000)
          return
        }
        if (limited) {
          logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
          writeCodex429(res, resetAt)
          return
        }
        logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeCodexTextSse(res, 'Fixed. The tax was rounded before the coupon came off, so I moved the rounding to the end.')
        return
      }

      // Codex subagent helper (if spawn_agent tool is available)
      if (scen.kind === 'helper-subagent') {
        const key = `sub:${tag}:${account}`
        if (!startedByTagAcct.has(key) && account === 'A') {
          startedByTagAcct.set(key, true)
          const tools = Array.isArray(parsed?.tools) ? parsed.tools.map((t) => t?.name) : []
          if (tools.includes('spawn_agent')) {
            logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, action: 'spawn_agent', status: 200, lastUser })
            writeCodexToolCallSse(res, parsed, { message: `[SCEN:hold-sub tag=${tag}] Wait for release.` }, 'spawn_agent')
            return
          }
          // Fallback: background exec_command if spawn_agent not exposed
          const relFile = join(runDir, scen.hold || `rel-${tag}`)
          const startedFile = join(runDir, `started-${scen.hold || `rel-${tag}`}`)
          const cmd = `"${nodeBin}" "${join(runDir, 'hold-wait.mjs')}" "${relFile}" "${startedFile}"`
          logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, action: 'bg_exec_fallback', tools, status: 200, lastUser })
          writeCodexToolCallSse(res, parsed, cmd, 'exec_command', 1000)
          return
        }
        if (account === 'A' && scen.hold) {
          await waitForFile(join(runDir, scen.hold), 30_000)
        }
        if (limited) {
          logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
          writeCodex429(res, resetAt)
          return
        }
        logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
        writeCodexTextSse(res, `Codex subagent continued on ${account}.`)
        return
      }

      if (scen.kind === 'question') {
        const key = `q:${tag}:${account}`
        if (!startedByTagAcct.has(key)) {
          startedByTagAcct.set(key, true)
          logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, action: 'request_user_input', status: 200, lastUser })
          writeCodexToolCallSse(
            res,
            parsed,
            {
              questions: [
                {
                  id: 'qa_q1',
                  header: 'Choice',
                  question: 'Which option should QA pick?',
                  options: [
                    { label: 'Option A', description: 'First choice' },
                    { label: 'Option B', description: 'Second choice' }
                  ]
                }
              ]
            },
            'request_user_input'
          )
          return
        }
        logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 200, lastUser })
        writeCodexTextSse(res, `Codex question answered on ${account}.`)
        return
      }

      if (limited) {
        logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 429, limited: true, lastUser })
        writeCodex429(res, resetAt)
        return
      }
      logEntry({ provider: 'codex', method: 'POST', url: urlPath, account, tag, status: 200, limited: false, lastUser })
      writeCodexTextSse(res, 'Fixed. The tax was rounded before the coupon came off, so I moved the rounding to the end.')
      return
    }

    // Usage endpoints (Claude /api/oauth/usage & Codex /wham/usage)
    if (req.method === 'GET' && (urlPath.includes('/wham/usage') || urlPath.endsWith('/usage'))) {
      const isClaudeUsage = urlPath.includes('/api/oauth/usage')
      const providerKey = isClaudeUsage ? 'claude' : 'codex'
      logEntry({ provider: providerKey, method: 'GET', url: urlPath, account, status: usageStatus, limited, pct: usagePct, resetAt })

      if (usageStatus !== 200) {
        res.writeHead(usageStatus, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'simulated_usage_unavailable' }))
        return
      }

      if (isClaudeUsage) {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            five_hour: { utilization: usagePct, resets_at: ctrl?.accounts?.[account]?.noReset ? null : new Date(resetAt * 1000).toISOString() },
            seven_day: { utilization: 5, resets_at: new Date((resetAt + 86400) * 1000).toISOString() }
          })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          plan_type: 'plus',
          rate_limit: {
            primary_window: {
              used_percent: usagePct,
              limit_window_seconds: 18000,
              ...(ctrl?.accounts?.[account]?.noReset ? { reset_at: null, reset_after_seconds: null } : { reset_at: resetAt, reset_after_seconds: Math.max(1, resetAt - Math.floor(Date.now() / 1000)) })
            },
            secondary_window: {
              used_percent: 5,
              limit_window_seconds: 604800,
              reset_at: resetAt + 86400,
              reset_after_seconds: 86400
            }
          }
        })
      )
      return
    }

    // Codex accounts/check
    if (req.method === 'GET' && /\/accounts\/check\b/.test(urlPath)) {
      const acctId = req.headers['chatgpt-account-id'] || `acct_fake_${String(account || 'a').toLowerCase()}`
      const origin = `http://127.0.0.1:${port}`
      const entry = {
        account_id: acctId,
        id: acctId,
        name: null,
        structure: 'personal',
        plan_type: 'plus',
        is_deactivated: false,
        can_access_with_session: true,
        is_fedramp_compliant_workspace: false,
        workspace_backend_origin: origin
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          accounts: { [acctId]: { ...entry, account: entry, features: [], entitlement: {} } },
          workspace_backend_origin: origin,
          account_ordering: [acctId]
        })
      )
      return
    }

    if (urlPath.includes('/event_logging') || urlPath.includes('/telemetry')) {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end('{}')
      return
    }

    logEntry({ provider: 'other', method: req.method, url: urlPath, account, status: 404 })
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: 'not_found', path: urlPath }))
  })
})

server.listen(port, '127.0.0.1', () => {
  logEntry({ event: 'listening', port, flagPath, telemetryLogPath, usageControlPath })
})
