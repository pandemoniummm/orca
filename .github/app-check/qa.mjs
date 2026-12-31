// node qa.mjs <claude|codex|antigravity> <case,...>  — drives a built, isolated copy of the app with invented accounts.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const S = import.meta.dirname, WT = process.env.QA_WT, OUT = process.env.QA_OUT, EXPECT = process.env.EXPECT ?? 'new'
const [provider, list] = process.argv.slice(2)
const mac = process.platform === 'darwin', win = process.platform === 'win32', linux = !mac && !win
const { chromium } = createRequire(path.join(WT, 'package.json'))('playwright-core')
const electron = createRequire(path.join(WT, 'package.json'))('electron')
const sleep = (t) => new Promise((r) => setTimeout(r, t))
const PROMPT = 'The total is one cent off when a coupon and tax both apply. Find out why and fix it.'
const ID = { claude: { A: 'qa-claude-a', B: 'qa-claude-b' }, codex: { A: 'fake-acct-a', B: 'fake-acct-b' } }[provider] ?? {}
const results = []
let base = Number(process.env.PORT ?? 9460)
const until = async (f, ms, what, step = 400) => { const end = Date.now() + ms; let last; while (Date.now() < end) { try { last = await f(); if (last) return last } catch (e) { last = e } await sleep(step) } throw new Error('timeout: ' + what + ' ' + String(last?.message ?? '').slice(0, 200)) }

async function run(state) {
  const name = `${EXPECT}-${provider}-${state}`, RUN = path.join(OUT, name), HOME = mac && process.env.GITHUB_ACTIONS ? os.homedir() : path.join(RUN, 'home')
  const log = (...a) => { const l = `[${name}] ${a.map((x) => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')}`; console.log(l); fs.appendFileSync(path.join(OUT, 'log.txt'), l + '\n') }
  const checks = [], check = (what, ok, seen) => { checks.push(!!ok); log(ok ? 'PASS' : 'FAIL', what, seen ?? '') }
  fs.mkdirSync(RUN, { recursive: true })
  const [CDP, MOCK, SINK] = [base, base + 1, base + 2]; base += 8
  let cdp = CDP
  execFileSync(process.execPath, [path.join(S, 'prep.mjs'), RUN, String(MOCK), '-', '-', '/nonexistent'], { env: { ...process.env, APP_HOME: HOME, FLOW: 'chat' }, stdio: 'ignore' })
  const bin = path.join(RUN, 'bin'), U = path.join(RUN, 'userData')
  const shim = (n, cmd, ...pre) => { const q = [cmd, ...pre].map((x) => `"${x}"`).join(' '); fs.writeFileSync(path.join(bin, n + (win ? '.cmd' : '')), win ? `@echo off\r\n${q} %*\r\n` : `#!/bin/sh\nexec ${q} "$@"\n`, { mode: 0o755 }) }
  if (win) { for (const n of ['claude', 'codex']) shim(n, process.env[n.toUpperCase() + '_BIN']) } else for (const n of ['claude', 'codex']) fs.symlinkSync(process.env[n.toUpperCase() + '_BIN'], path.join(bin, n))
  shim('agy', process.execPath, path.join(S, 'agy.cjs'))
  const tokens = path.join(HOME, '.gemini', 'antigravity-cli'); fs.mkdirSync(tokens, { recursive: true })
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), now = Math.floor(Date.now() / 1000)
  const token = (tag, email) => JSON.stringify({ auth_method: 'consumer', id_token: `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: 'https://accounts.google.com', sub: 'sub_' + tag, email, email_verified: true, iat: now - 60, exp: now + 86400 })}.sig`, id_token_email: email, token: { access_token: 'ya29.fake-' + tag, refresh_token: '1//fake-' + tag, token_type: 'Bearer', expiry: new Date(Date.now() + 864e5).toISOString() } })
  const login = (t) => {
    const f = path.join(tokens, 'antigravity-oauth-token'); fs.writeFileSync(f, t, { mode: 0o600 })
    if (win) { const r = spawnSync('icacls', [f, '/inheritance:r', '/grant:r', `${process.env.USERNAME}:F`], { encoding: 'utf8' }); if (r.status !== 0) log('icacls', r.stdout + r.stderr) }
  }
  // A disposable keychain on the throwaway Mac holds the invented logins.
  const KEY = path.join(RUN, 'temporary.keychain-db'), security = (...a) => execFileSync('/usr/bin/security', a, { stdio: ['ignore', 'pipe', 'pipe'] })
  if (mac) {
    security('create-keychain', '-p', 'fixture', KEY); security('set-keychain-settings', '-lut', '7200', KEY); security('list-keychains', '-d', 'user', '-s', KEY); security('default-keychain', '-d', 'user', '-s', KEY); security('unlock-keychain', '-p', 'fixture', KEY)
    for (const id of fs.readdirSync(path.join(U, 'claude-profiles'))) { const d = path.join(U, 'claude-profiles', id, 'home'); security('add-generic-password', '-U', '-a', os.userInfo().username, '-s', 'Claude Code-credentials-' + createHash('sha256').update(d).digest('hex').slice(0, 8), '-w', JSON.stringify(JSON.parse(fs.readFileSync(path.join(d, '.credentials.json'), 'utf8'))), '-T', '/usr/bin/security', KEY) }
  }
  const crt = path.join(RUN, 'tmp', 'usage-proxy.crt'), keep = ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'ProgramFiles', 'ProgramData', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'USERNAME', 'PUBLIC', 'PSModulePath']
  const env = {
    ...(win ? Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]])) : { USER: os.userInfo().username, LOGNAME: os.userInfo().username, SHELL: mac ? '/bin/zsh' : '/bin/bash', TERM: 'xterm-256color', TMPDIR: path.join(RUN, 'tmp') }),
    ...(linux ? { DISPLAY: process.env.DISPLAY, ...(process.env.XAUTHORITY ? { XAUTHORITY: process.env.XAUTHORITY } : {}), XDG_SESSION_TYPE: 'x11', DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS ?? 'disabled:', XDG_RUNTIME_DIR: path.join(RUN, 'tmp') } : {}),
    LANG: 'en_US.UTF-8', TZ: 'America/Los_Angeles', DO_NOT_TRACK: '1', QA_RUN: RUN, QA_WT: WT, ORCA_BACKGROUND_LAUNCH: '1', ORCA_DISABLE_MACOS_LOGIN_SHELL: '1', ORCA_E2E_USER_DATA_DIR: U, ORCA_E2E_HOME_DIR: HOME, HOME, USERPROFILE: HOME,
    CLAUDE_CONFIG_DIR: path.join(HOME, '.claude'), CODEX_HOME: path.join(HOME, '.codex'), MOCK_OPENAI_KEY: 'fake', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    HTTP_PROXY: `http://127.0.0.1:${SINK}`, HTTPS_PROXY: `http://127.0.0.1:${SINK}`, NO_PROXY: '127.0.0.1,localhost', NODE_TLS_REJECT_UNAUTHORIZED: '0', NODE_EXTRA_CA_CERTS: crt, SSL_CERT_FILE: crt, XDG_CONFIG_HOME: path.join(HOME, '.config'), XDG_DATA_HOME: path.join(HOME, '.local', 'share'), XDG_STATE_HOME: path.join(HOME, '.local', 'state'), XDG_CACHE_HOME: path.join(HOME, '.cache'),
    ...(win ? { APPDATA: path.join(HOME, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(HOME, 'AppData', 'Local'), TEMP: path.join(RUN, 'tmp'), TMP: path.join(RUN, 'tmp'), QA_CREDENTIAL_LOG: path.join(RUN, 'credential-calls.log'), Path: [bin, path.dirname(process.execPath), `${process.env.ProgramFiles}\\Git\\cmd`, `${process.env.SystemRoot}\\System32`, process.env.SystemRoot, `${process.env.SystemRoot}\\System32\\WindowsPowerShell\\v1.0`].join(';') } : { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':') })
  }
  if (win) { fs.mkdirSync(env.APPDATA, { recursive: true }); fs.mkdirSync(env.LOCALAPPDATA, { recursive: true }) }
  const sec = () => Math.floor(Date.now() / 1000), H = 3600
  const TA = state === 'timed' ? sec() + Number(process.env.TIMED_SEC ?? 150) : sec() + 50 * H, TB = sec() + 75 * H
  const usage = (b) => fs.writeFileSync(path.join(RUN, 'usage-control.json'), JSON.stringify({ accounts: { A: { limited: true, usagePct: 100, resetAtSec: TA, noReset: state === 'noreset' }, B: { resetAtSec: TB, ...b }, C: { limited: true, usagePct: 100, resetAtSec: TB } } }))
  const B = { unreadable: { usageStatus: 500 }, timed: { usageStatus: 500 }, noreset: { usageStatus: 500 }, 'full-time': { limited: true, usagePct: 100 }, 'full-notime': { limited: true, usagePct: 100, noReset: true }, room: { usagePct: 5 } }[state]
  usage(B)
  const helpers = []
  if (linux) {
    // Every run has its own bus and an empty throwaway keyring; the machine's own are never reachable.
    fs.chmodSync(path.join(RUN, 'tmp'), 0o700)
    const bus = spawn('dbus-daemon', ['--session', '--nofork', '--print-address=1'], { env: { ...env, DBUS_SESSION_BUS_ADDRESS: '' }, stdio: ['ignore', 'pipe', 'ignore'] }); helpers.push(bus)
    env.DBUS_SESSION_BUS_ADDRESS = await new Promise((r) => bus.stdout.once('data', (d) => r(String(d).trim())))
    const ring = spawn('gnome-keyring-daemon', ['--unlock', '--components=secrets', '--foreground'], { env, stdio: ['pipe', 'ignore', 'ignore'] }); helpers.push(ring); ring.stdin.end('fixture'); await sleep(900)
  }
  const kids = [...helpers, spawn(process.execPath, [path.join(S, 'server.mjs'), String(MOCK), path.join(RUN, 'limit.flag'), path.join(RUN, 'server.jsonl'), path.join(RUN, 'telemetry.jsonl'), path.join(RUN, 'usage-control.json')], { stdio: 'ignore' }), spawn(process.execPath, [path.join(S, 'sink.mjs'), String(SINK), path.join(RUN, 'sink.log'), String(MOCK), path.join(RUN, 'tmp')], { stdio: 'ignore' })]
  const stopKids = () => kids.forEach((k) => k.kill()); process.once('exit', stopKids); for (const g of ['SIGTERM', 'SIGINT']) process.once(g, () => { stopKids(); app?.kill('SIGKILL'); process.exit(4) })
  await sleep(700); if (kids.some((k) => k.exitCode !== null)) throw new Error('a helper ended: ' + kids.map((k) => path.basename(k.spawnargs[1] ?? '') + ':' + k.exitCode).join(' '))
  const lines = (f) => fs.existsSync(path.join(RUN, f)) ? fs.readFileSync(path.join(RUN, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  // What reached the picked account: turns by outcome, only the ones that say Continue.
  const onB = () => provider === 'antigravity' ? lines('agy.jsonl').filter((e) => e.prompt === 'B' && e.cont) : lines('server.jsonl').filter((e) => e.method === 'POST' && e.provider === provider && e.account === 'B' && /^Continue where/.test(e.lastUser ?? ''))
  const hitA = () => provider === 'antigravity' ? lines('agy.jsonl').some((e) => e.prompt === 'A' && e.limited) : lines('server.jsonl').some((e) => e.provider === provider && e.account === 'A' && e.status === 429)
  let app, browser, page, boot = 0
  const up = async () => {
    boot++; if (boot > 1) cdp += 4
    const out = fs.openSync(path.join(RUN, `app${boot}.log`), 'w')
    app = spawn(electron, [WT, '--no-sandbox', '--disable-gpu', ...(linux ? ['--ozone-platform=x11'] : []), `--user-data-dir=${U}`, `--remote-debugging-port=${cdp}`, '--remote-debugging-address=127.0.0.1', `--password-store=${linux ? 'gnome-libsecret' : 'basic'}`, '--use-mock-keychain', '--ignore-certificate-errors', `--proxy-server=http://127.0.0.1:${SINK}`, '--proxy-bypass-list=localhost,127.0.0.1'], { cwd: WT, env, stdio: ['ignore', out, out] })
    browser = await until(async () => { if (app.exitCode !== null) throw new Error('app ended ' + app.exitCode); return chromium.connectOverCDP(`http://127.0.0.1:${cdp}`) }, 90000, 'app start', 1000)
    page = await until(() => browser.contexts()[0].pages().find((p) => !p.url().startsWith('devtools')), 30000, 'window')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForFunction(() => Boolean(window.api?.runtime?.call && window.api?.repos), { timeout: 40000 })
    await until(() => rpc('worktree.ps', {}).then(() => 1), 40000, 'host')
  }
  const down = async () => { if (!app || app.exitCode !== null) return; await Promise.race([(async () => { const s = await browser.newBrowserCDPSession(); await s.send('Browser.close') })().catch(() => {}), sleep(6000).then(() => log('close call unanswered after 6 s'))]); await until(() => app.exitCode !== null || app.signalCode !== null, 40000, 'quit', 200).then(() => log('graceful quit'), () => { if (win) spawnSync('taskkill', ['/PID', String(app.pid), '/T', '/F']); app.kill('SIGKILL'); log('FORCED quit') }); await sleep(1200) }
  const rpc = async (method, params) => { const r = await page.evaluate((a) => window.api.runtime.call(a), { method, params }); if (!r || r.ok === false) throw new Error(method + ' ' + JSON.stringify(r?.error ?? r).slice(0, 300)); return r.result ?? r }
  const dismiss = async () => { for (const t of ['Use Chat UI', 'Keep Minimal', 'Got it', 'Skip', 'Not now', 'Maybe later', 'Set up later', 'Dismiss']) await page.evaluate((t) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === t)?.click(), t).catch(() => {}); if (await page.evaluate(() => !![...document.querySelectorAll('[role=dialog]')].find((d) => d.getBoundingClientRect().height > 100)).catch(() => false)) { await page.keyboard.press('Escape'); await sleep(500) } }
  const card = () => page.evaluate(() => { const c = [...document.querySelectorAll('[data-native-chat-usage-card]')].find((e) => e.getBoundingClientRect().height > 5); if (!c) return null; const k = c.cloneNode(true); k.querySelectorAll('.sr-only').forEach((e) => e.remove()); k.style.cssText = 'position:fixed;left:-9999px;width:900px'; c.parentElement.append(k); const text = k.innerText; k.remove(); return { text: text.split('\n').map((t) => t.replace(/\u00a0/g, ' ').trim()).filter(Boolean), buttons: [...c.querySelectorAll('button')].map((b) => b.ariaLabel || b.innerText.trim()) } })
  const shot = async (n) => {
    fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true })
    await page.evaluate((h) => { const w = document.createTreeWalker(document.body, 4); while (w.nextNode()) if (w.currentNode.data.includes(h)) w.currentNode.data = w.currentNode.data.replaceAll(h, 'Studio') }, os.hostname().split('.')[0]).catch(() => {})
    const s = await page.context().newCDPSession(page)
    const data = await Promise.race([new Promise((r) => { s.on('Page.screencastFrame', async (f) => { await s.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}); r(f.data) }); void s.send('Page.startScreencast', { format: 'png' }) }), sleep(8000)])
    const still = await Promise.race([s.send('Page.captureScreenshot', { format: 'png' }).then((r) => r.data), sleep(8000)]); await s.send('Page.stopScreencast').catch(() => {}); await s.detach().catch(() => {})
    if (still || data) fs.writeFileSync(path.join(OUT, 'shots', `${process.platform}-${name}-${n}.png`), Buffer.from(still ?? data, 'base64')); else log('no picture', n)
  }
  const inChat = () => page.evaluate((t) => [...document.querySelectorAll('[data-native-chat-scroll], [data-chat-rows]')].some((e) => e.getBoundingClientRect().height > 50 && e.innerText.includes(t)), PROMPT.slice(0, 40))
  const openChat = async (sid) => {
    for (let i = 0; i < 6; i++) {
      await dismiss(); await sleep(500); await dismiss()
      await rpc('agentSession.reveal', { sessionId: sid }).catch((e) => i || log('reveal', e.message)); await sleep(1500)
      if (await inChat()) return
      const row = page.locator('[role=option][data-worktree-id], [data-worktree-id]').first()
      if (await row.count()) await row.click({ force: true, timeout: 3000 }).catch(() => {}); await sleep(1500)
      if (await inChat()) return
      const tab = page.locator('[data-tab-id]').first(); if (await tab.count()) await tab.click({ force: true, timeout: 3000 }).catch(() => {}); await sleep(1000)
      if (await inChat()) return
    }
    log('chat not on screen', (await page.evaluate(() => document.body.innerText)).slice(0, 900).replace(/\n+/g, ' | '), await page.evaluate(() => [...document.querySelectorAll('[role=dialog],[role=option],[data-tab-id],[data-worktree-id]')].slice(0, 12).map((e) => [e.getAttribute('role'), e.dataset.tabId?.slice(0, 8), e.dataset.worktreeId?.slice(0, 20), e.innerText.slice(0, 60)])))
  }
  const tip = async () => { await page.mouse.move(5, 5); await page.locator('[data-native-chat-usage-card] button', { hasText: 'Continue' }).first().hover(); await sleep(1300); const t = await page.evaluate(() => [...document.querySelectorAll('[role=tooltip]')].map((e) => e.innerText).filter(Boolean)); return t[0] ?? null }
  const menu = async () => { await page.mouse.move(5, 5); await page.locator('[data-native-chat-usage-card] button[aria-label="More actions"]').first().click(); await sleep(700); const t = await page.evaluate(() => [...document.querySelectorAll('[role=menuitem]')].map((e) => e.innerText.trim())); await page.keyboard.press('Escape'); await sleep(400); return t }
  const clock = (s) => new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' }).format(new Date(s * 1000)).replace(/\u202f/g, ' ').replace(',', '')
  try {
    login(token('a', 'personal@example.com'))
    await up(); log('app', JSON.parse(fs.readFileSync(path.join(WT, 'package.json'))).version, process.env.APP_COMMIT ?? '')
    await page.evaluate((p) => window.api.repos.add({ path: p, kind: 'git' }), path.join(RUN, 'repo')); await sleep(1500); await dismiss()
    let agy
    if (provider === 'antigravity') {
      await rpc('accounts.antigravityAddCurrent', { runtime: 'host' }); login(token('b', 'work@example.com'))
      const r = await rpc('accounts.antigravityAddCurrent', { runtime: 'host' }); agy = Object.fromEntries(r.accounts.map((a) => [a.email, a.id]))
      await rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: agy['personal@example.com'] }); await sleep(1500)
    }
    if (provider !== 'antigravity') { const l = await page.evaluate(async ({ p, id }) => { const a = p === 'codex' ? window.api.codexAccounts : window.api.claudeAccounts; const was = (await a.list()).activeAccountId; const r = await a.select({ accountId: id }).catch((e) => String(e)); return [was, r?.activeAccountId ?? r] }, { p: provider, id: ID.A }); log('signed in as', l); await sleep(1500) }
    const l = await rpc('agent.launch', { agent: provider, surface: 'chat', target: { kind: 'existing', worktree: `path:${path.join(RUN, 'repo')}` }, prompt: { text: PROMPT, delivery: 'submit' }, presentation: 'focused' })
    const o = l.outcome ?? l, sid = o.sessionId ?? o.orcaSessionId ?? String(o.handle || '').split(':').pop()
    await openChat(sid); await until(hitA, 90000, 'the limit on the first account'); const before = await until(card, 30000, 'the card'); await sleep(1500)
    log('before the pick', await card()); await shot('1-before')
    const pickedAt = Date.now()
    if (provider === 'antigravity') await rpc('accounts.antigravitySelect', { target: { runtime: 'host' }, accountId: agy['work@example.com'] })
    else await page.evaluate(({ p, id }) => (p === 'codex' ? window.api.codexAccounts : window.api.claudeAccounts).select({ accountId: id }), { p: provider, id: ID.B })
    await page.evaluate(() => window.api.rateLimits?.refresh?.()).catch(() => {}); await sleep(13000); await page.evaluate(() => window.api.rateLimits?.refresh?.()).catch(() => {}); await sleep(12000); await dismiss()
    const picked = await card(), flat = (c) => (c?.text ?? []).join(' | '); log('after the pick', picked)
    const isNew = EXPECT === 'new', wantsTime = { unreadable: TA, timed: TA, 'full-time': TB }[state]
    const judge = async (c, when) => {
      if (state === 'room') return check(`${when}: a picked account with room says it can continue, or the chat went on`, !c || /can continue now/.test(flat(c)), flat(c))
      if (!isNew) return log(`${when}: today`, flat(c), c?.buttons)
      check(`${when}: the card keeps "Account limit hit"`, /^Account limit hit/.test(flat(c)), flat(c)); check(`${when}: Continue is there`, c?.buttons.includes('Continue')); check(`${when}: Switch account is ${B.limited && provider !== 'codex' ? 'still there' : 'as today, not there'}`, c?.buttons.includes('Switch account') === !!(B.limited && provider !== 'codex'), c?.buttons); check(`${when}: no account name on the card`, !/@/.test(flat(c)))
      const today = wantsTime && clock(wantsTime).split(' ').slice(1).join(' ')
      check(`${when}: ${wantsTime ? 'names the planned time ' + clock(wantsTime) : 'names no time'}`, wantsTime ? flat(c).includes(state === 'timed' ? today : 'Auto ' + clock(wantsTime)) : !/Auto|Back/.test(flat(c)), flat(c))
    }
    await judge(picked, 'after the pick'); await shot('2-picked')
      if (process.env.PICTURES && ['unreadable', 'full-time', 'full-notime'].includes(state)) for (const theme of ['dark', 'light']) { await page.evaluate((t) => { const c = document.documentElement.classList; c.toggle('dark', t === 'dark'); c.toggle('light', t === 'light'); document.documentElement.style.colorScheme = t }, theme); await sleep(900); for (const [n, w] of [['wide', 1280], ['narrow', 860]]) { await page.setViewportSize({ width: w, height: 800 }); await sleep(900); await page.mouse.move(5, 5); await sleep(500); await shot(`4-${theme}-${n}`) } }
    await page.setViewportSize({ width: 1280, height: 800 })
    if (state !== 'timed' && picked?.buttons.includes('Continue')) {
      await page.setViewportSize({ width: 1280, height: 800 })
      const t = await tip(); await shot('3-pointing'); if (isNew && state !== 'room') check('pointing at Continue names the account', t === 'Continues with work@example.com' || t?.startsWith('Continues with work@example.com'), t); else log('tooltip', t)
      const m = await menu(); log('menu', m); if (isNew && state !== 'room') check('More offers to cancel only a planned try', m.some((x) => /^Don.t continue at/.test(x)) === !!wantsTime, m)
      await page.setViewportSize({ width: 1280, height: 800 })
    }
    check('nothing reached the picked account by itself', state === 'room' || onB().length === 0, onB().length)
    if (process.env.PHONE_DIRS && ['unreadable', 'full-time', 'full-notime', 'room'].includes(state) && picked) for (const spec of process.env.PHONE_DIRS.split(';')) {
      const [tag, repo] = spec.split('='), P = path.join(OUT, 'phone'); fs.mkdirSync(P, { recursive: true })
      for (const theme of tag === 'new' ? ['dark', 'light'] : ['dark']) {
        const r = spawnSync(process.execPath, [path.join(S, 'phone.mjs'), RUN, String(cdp), path.join(repo, 'out', 'mobile-web'), 'wait|12000', 'card', `shot|${name}-phone_${tag}-${theme}`], { env: { ...process.env, THEME: theme, PHONE_REPO: WT, PHONE_OUT: P }, encoding: 'utf8', timeout: 120000 })
        const c = /EV card (.*)/.exec(r.stdout)?.[1] ?? r.stdout.slice(-300) + r.stderr.slice(-300); log(`phone ${tag} ${theme}`, c)
        if (isNew && tag === 'new' && state !== 'room') check('phone shows the limit with Continue' + (wantsTime ? ' and the time' : ' and no time'), /limit reached/.test(c) && /"Continue"/.test(c) && /Continues at/.test(c) === !!wantsTime)
      }
    }
    if (state === 'timed') {
      if (process.env.TIMED_RESTART) { await down(); await up(); await openChat(sid) }
      const got = await until(() => onB().length, (TA - sec() + 200) * 1000, 'the planned try').catch((e) => (log(e.message), 0)); const late = sec() - TA
      check('the planned try reached the picked account once, at its time', isNew ? got === 1 && late >= 0 && late < 190 : true, { got, secondsAfter: late }); await sleep(9000); check('and not again', !isNew || onB().length === 1, onB().length); await shot('5-continued')
    } else {
      await down(); await up(); await openChat(sid); await sleep(12000); log('after a restart, before usage was read', await card()); for (let i = 0; i < 2; i++) { await page.evaluate(() => window.api.rateLimits?.refresh?.()).catch(() => {}); await sleep(11000) } const again = await card(); log('after a restart', again); await judge(again, 'after a restart'); await shot('5-restarted')
      if (again?.buttons.includes('Continue')) {
        await dismiss()
        await page.locator('[data-native-chat-usage-card] button', { hasText: 'Continue' }).first().click()
        const got = await until(() => onB().length, 60000, 'Continue on the picked account').catch((e) => (log(e.message), 0)); check('Continue reached the picked account', got >= 1, got); await sleep(9000)
        check('exactly one message', onB().length === 1, onB().length); const end = await card(); log('after Continue', end); check(B.limited ? 'the picked account refused, so the limit card is there' : 'the card is gone', B.limited ? /Account limit hit/.test(flat(end)) : !end, flat(end)); await shot('6-continued')
      }
    }
    if (win) log('credential calls', fs.existsSync(env.QA_CREDENTIAL_LOG) ? fs.readFileSync(env.QA_CREDENTIAL_LOG, 'utf8').split('\n').filter(Boolean).length : 0)
    log('outside traffic refused', lines.length && fs.existsSync(path.join(RUN, 'sink.log')) ? fs.readFileSync(path.join(RUN, 'sink.log'), 'utf8').split('\n').filter((l) => / CONNECT /.test(l)).length : 0)
  } catch (e) { check('ran to the end', false, e.message.slice(0, 400)); if (page) { await shot('error').catch(() => {}); log('screen', (await page.evaluate(() => document.body.innerText).catch(() => '')).slice(-500).replace(/\n+/g, ' | ')) } log('app log', fs.existsSync(path.join(RUN, `app${boot}.log`)) ? fs.readFileSync(path.join(RUN, `app${boot}.log`), 'utf8').slice(-700) : '') }
  await down().catch(() => {}); if (app && app.exitCode === null) app.kill('SIGKILL')
  kids.forEach((k) => k.kill()); if (mac) try { security('delete-keychain', KEY) } catch {}
  results.push([name, checks.filter(Boolean).length, checks.length]); log(`DONE ${checks.filter(Boolean).length}/${checks.length}`)
  if (mac && process.env.GITHUB_ACTIONS) for (const d of ['.claude', '.codex', '.gemini', '.claude.json', '.orca']) fs.rmSync(path.join(HOME, d), { recursive: true, force: true })
}
for (const s of list.split(',')) await run(s)
for (const [n, p, t] of results) console.log(`${p === t ? 'OK  ' : 'BAD '} ${n} ${p}/${t}`)
process.exitCode = 0
process.exit(results.every(([, p, t]) => p === t) ? 0 : 1)
