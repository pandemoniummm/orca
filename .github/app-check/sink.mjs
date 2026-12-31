#!/usr/bin/env node
// Local HTTP/CONNECT sink proxy that refuses any non-loopback network traffic with 503
// and logs every attempted host so QA proves nothing reached a real provider.
// Relays ONLY local usage endpoints and PostHog telemetry to 127.0.0.1:<mockPort>.
import http from 'node:http'
import tls from 'node:tls'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const rawArgs = process.argv.slice(2)
const telemetryRelay = rawArgs.includes('--telemetry-relay')
const positional = rawArgs.filter((a) => !a.startsWith('--'))
const [portArg, logPath, mockPortArg, certDir] = positional
if (!portArg || !logPath) {
  console.error('Usage: node sink-proxy.mjs <port> <logPath> [mockPort] [certDir] [--telemetry-relay]')
  process.exit(2)
}
const port = Number(portArg)
const mockPort = mockPortArg ? Number(mockPortArg) : 0

function log(line) {
  appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`)
}

let tlsCtx = null
if (mockPort > 0 && certDir) {
  const keyPath = join(certDir, 'usage-proxy.key')
  const certPath = join(certDir, 'usage-proxy.crt')
  if (existsSync(keyPath) && existsSync(certPath)) {
    tlsCtx = tls.createSecureContext({
      key: readFileSync(keyPath),
      cert: readFileSync(certPath)
    })
  }
}

const ALLOWED_GET_RELAY = new Map([
  ['api.anthropic.com', '/api/oauth/usage'],
  ['chatgpt.com', '/backend-api/wham/usage']
])

const POSTHOG_HOSTS = new Set(['us.i.posthog.com'])

function isAllowedHost(host) {
  if (ALLOWED_GET_RELAY.has(host)) return true
  if (telemetryRelay && POSTHOG_HOSTS.has(host)) return true
  return false
}

function createRelayHttpServer(targetHost) {
  return http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0]
    if (telemetryRelay && POSTHOG_HOSTS.has(targetHost)) {
      if (req.method === 'POST' && /^\/(batch|capture|e|i\/v0\/e)\b/.test(urlPath)) {
        log(`LOCAL_TELEMETRY_RELAY ${targetHost} ${req.method} ${urlPath}`)
        const fwdHeaders = {}
        for (const h of ['content-type', 'content-encoding', 'content-length', 'accept', 'user-agent']) {
          if (req.headers[h]) fwdHeaders[h] = req.headers[h]
        }
        const upstream = http.request(
          {
            hostname: '127.0.0.1',
            port: mockPort,
            path: `/posthog${req.url || '/batch/'}`,
            method: 'POST',
            headers: fwdHeaders
          },
          (upRes) => {
            res.writeHead(upRes.statusCode || 200, upRes.headers)
            upRes.pipe(res)
          }
        )
        upstream.on('error', (err) => {
          log(`LOCAL_TELEMETRY_RELAY_ERR ${targetHost} ${err.message}`)
          if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain', connection: 'close' })
          res.end(`Local telemetry relay error: ${err.message}\n`)
        })
        req.pipe(upstream)
        return
      }
      log(`BLOCKED_HTTPS ${targetHost} ${req.method} ${urlPath}`)
      res.writeHead(503, { 'content-type': 'text/plain', connection: 'close' })
      res.end('QA sink proxy blocked non-capture PostHog request\n')
      return
    }

    if (targetHost === 'api.anthropic.com' && urlPath.startsWith('/v1/messages')) {
      const headers = { ...req.headers }
      delete headers.host
      const up = http.request({ hostname: '127.0.0.1', port: mockPort, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
      up.on('error', () => res.destroy())
      req.pipe(up)
      return
    }
    const allowedPath = ALLOWED_GET_RELAY.get(targetHost)
    if (req.method !== 'GET' || urlPath !== allowedPath) {
      log(`BLOCKED_HTTPS ${targetHost} ${req.method} ${urlPath}`)
      res.writeHead(503, { 'content-type': 'text/plain', connection: 'close' })
      res.end('QA sink proxy blocked external HTTPS request\n')
      return
    }
    log(`LOCAL_USAGE_RELAY ${targetHost} ${req.method} ${urlPath}`)
    const fwdHeaders = {}
    for (const h of ['authorization', 'chatgpt-account-id', 'anthropic-beta', 'accept', 'user-agent']) {
      if (req.headers[h]) fwdHeaders[h] = req.headers[h]
    }
    const upstream = http.request(
      {
        hostname: '127.0.0.1',
        port: mockPort,
        path: req.url,
        method: 'GET',
        headers: fwdHeaders
      },
      (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers)
        upRes.pipe(res)
      }
    )
    upstream.on('error', (err) => {
      log(`LOCAL_USAGE_RELAY_ERR ${targetHost} ${err.message}`)
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain', connection: 'close' })
      res.end(`Local relay error: ${err.message}\n`)
    })
    upstream.end()
  })
}

const relayServers = new Map()
for (const host of [...ALLOWED_GET_RELAY.keys(), ...POSTHOG_HOSTS]) {
  relayServers.set(host, createRelayHttpServer(host))
}

const server = http.createServer((req, res) => {
  log(`HTTP ${req.method} ${(req.url || '').split('?')[0]}`)
  res.writeHead(503, { 'content-type': 'text/plain', connection: 'close' })
  res.end('QA sink proxy blocked external request\n')
})

server.on('connect', (req, socket, head) => {
  const target = String(req.url || '')
  const [host, portStr] = target.split(':')
  if (tlsCtx && portStr === '443' && isAllowedHost(host)) {
    const kind = POSTHOG_HOSTS.has(host) ? 'CONNECT_LOCAL_TELEMETRY_RELAY' : 'CONNECT_LOCAL_USAGE_RELAY'
    log(`${kind} ${target}`)
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    const tlsSocket = new tls.TLSSocket(socket, {
      isServer: true,
      secureContext: tlsCtx
    })
    tlsSocket.on('error', () => {
      try {
        socket.destroy()
      } catch {}
    })
    if (head && head.length > 0) socket.unshift(head)
    relayServers.get(host).emit('connection', tlsSocket)
    return
  }
  log(`CONNECT ${target}`)
  socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n')
})

server.listen(port, '127.0.0.1', () => {
  log(`LISTENING 127.0.0.1:${port}${tlsCtx ? ` mockPort=${mockPort} telemetryRelay=${telemetryRelay}` : ''}`)
})
