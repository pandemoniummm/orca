// phone.mjs <run> <cdp of host app> <bundleDir> <steps...> : built phone page against the real host, paired as a phone
import { createRequire } from 'node:module'; import fs from 'node:fs'; import { createServer } from 'node:http'; import { once } from 'node:events'; import { extname, join } from 'node:path'; import { brotliDecompressSync } from 'node:zlib'
const repo = process.env.PHONE_REPO, D = process.env.PHONE_OUT + '/'
const req = createRequire(join(repo, 'package.json')), esbuild = req('esbuild'), { chromium } = req('playwright-core')
const [run, cdp, dir, ...list] = process.argv.slice(2), sleep = (t) => new Promise((r) => setTimeout(r, t))
const kill = setTimeout(() => { console.log('TIMEOUT'); process.exit(2) }, 110000)
const M = await import(join(repo, 'config/scripts/build/mobile-web-app/mobile-web-bundle-manifest.mjs')), RM = await import(join(repo, 'config/scripts/build/mobile-web-app/mobile-web-page-routes.mjs'))
const { outputFiles } = await esbuild.build({ stdin: { contents: `export { pairMobileClient } from './tests/e2e/remote/mobile-mirror/paired-mobile-client'
export { BRIDGE_NATIVE_GRANTS, createBridgeInitFrame } from './mobile/src/mobile-web-shell/bridge/protocol/bridge-init-frame'
export { substituteBridgePageClientIdentity } from './mobile/src/mobile-web-shell/bridge/client-state/bridge-page-client-identity'`, resolveDir: repo }, bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'error', conditions: ['orca-source'], external: ['electron'] })
fs.writeFileSync(D + 'dep' + process.pid + '.cjs', outputFiles[0].contents); const dep = createRequire(import.meta.url)(D + 'dep' + process.pid + '.cjs'); fs.unlinkSync(D + 'dep' + process.pid + '.cjs')
const man = JSON.parse(fs.readFileSync(join(dir, 'manifest.json'), 'utf8')), assets = new Map(man.assets.map((a) => ['/' + a.path, a]))
const server = createServer((q, r) => { const p = (q.url || '/').split('?')[0], a = assets.get(p === '/' ? '/' + M.MOBILE_WEB_BUNDLE_ENTRYPOINT : p); if (!a) return r.writeHead(404).end(); const b = a.brotliByteLength === undefined ? fs.readFileSync(join(dir, a.path)) : brotliDecompressSync(fs.readFileSync(join(dir, M.mobileWebBundleBrotliPath(a.path)))); r.writeHead(200, { 'content-type': M.contentTypeForExtension(extname(a.path).slice(1)) }).end(b) })
await once(server.listen(0, '127.0.0.1'), 'listening'); const origin = 'http://127.0.0.1:' + server.address().port
const hostB = await chromium.connectOverCDP('http://127.0.0.1:' + cdp); let host; for (let i = 0; i < 40 && !(host = hostB.contexts()[0].pages().find((p) => !p.url().startsWith('devtools'))); i++) await sleep(500)
await host.waitForFunction(() => Boolean(window.api?.mobile), { timeout: 40000 })
const offer = await host.evaluate(() => window.api.mobile.getPairingQR({ address: '127.0.0.1', connectionMode: 'local-only' })); if (!offer?.available) throw new Error('offer ' + JSON.stringify(offer).slice(0, 300))
const client = dep.pairMobileClient({ pairingUrl: offer.pairingUrl }), st = await client.call('status.get', {}); console.log('EV kept capability', st.capabilities.includes('terminal.keptClaudeCreate.v1'))
const wt = await host.evaluate(async (p) => { const r = (await window.api.repos.list()).find((x) => x.path === p); const q = r ?? (await window.api.repos.list())[0]; return q.id + '::' + q.path }, run + '/repo')
const theme = process.env.THEME ?? 'dark', W = +(process.env.W ?? 390), H = +(process.env.H ?? 780), lang = process.env.UL ?? 'en', kb = +(process.env.KB ?? 0)
const br = await chromium.launch({ headless: true, executablePath: process.env.CHROME }), page = await (await br.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, colorScheme: theme, isMobile: true, hasTouch: true })).newPage(); page.setDefaultTimeout(12000)
await page.route((u) => u.origin !== origin, (r) => r.abort()); page.on('pageerror', (e) => console.log('EV pageerror', e.message.slice(0, 200)))
const init = dep.createBridgeInitFrame({ sessionId: 'qa', buildId: man.buildId ?? 'qa', connection: { state: 'connected', reconnectAttempt: 0, lastConnectedAt: Date.now(), lastInboundAt: Date.now(), generation: 0 }, route: { pathname: `/h/qa-host/session/${encodeURIComponent(wt)}`, params: { name: 'checkout' } }, pageRoutes: RM.MOBILE_WEB_PAGE_ROUTES.map((r) => r.pathname), granted: dep.BRIDGE_NATIVE_GRANTS, host: { id: 'qa-host', name: 'Studio Mac', endpoint: offer.endpoint, lastConnected: Date.now() }, storage: { 'orca:defaultSessionView': process.env.VIEW ?? 'chat' }, uiLocale: lang, colorScheme: theme, ...(kb ? { keyboardInset: kb } : {}), ownsHostArea: true })
const post = (f) => page.evaluate((d) => globalThis.orcaBridge?.onmessage?.({ data: d }), JSON.stringify({ v: init.v, ...f })).catch(() => {})
const store = new Map(), subs = new Map(), calls = []
const native = (m, p) => m === 'native.store.rows' ? (p?.action === 'read' ? { values: (p.keys ?? []).map((k) => store.get(p.table + ':' + k) ?? null), deferred: [] } : (() => { for (const o of p?.ops ?? []) o.value === null ? store.delete(p.table + ':' + o.key) : store.set(p.table + ':' + o.key, o.value); return { written: true } })()) : m === 'native.storage.read' ? { value: null } : m === 'native.pairings.installations' ? { installationIds: [] } : { ok: true }
const fail = (id, m) => post({ id, type: 'error', error: { category: 'rpc', message: m, isRpcDeliveryUnknown: false } })
await page.exposeBinding('postShell', async (_s, json) => { const f = JSON.parse(json)
  if (f.type === 'ready') return post(init)
  if (f.type === 'request') { if (f.method.startsWith('native.')) return post({ id: f.id, type: 'reply', payload: { id: f.id, ok: true, result: native(f.method, f.params), _meta: { runtimeId: 'qa' } } })
    calls.push(f.method); try { const r = await client.request(f.method, dep.substituteBridgePageClientIdentity(f.params, offer.deviceId ?? null), f.options?.timeoutMs ?? 30000); if (/^accounts\.(kept|use)/.test(f.method)) console.log('EV rpc', f.method, JSON.stringify(f.params).slice(0, 260), '=>', JSON.stringify(r.ok ? r.result : r.error).slice(0, 200)); return post({ id: f.id, type: 'reply', payload: { ...r, id: f.id } }) } catch (e) { return fail(f.id, String(e?.message ?? e)) } }
  if (f.type === 'subscribe') { let seq = 0; calls.push('sub:' + f.method); try { subs.set(f.id, await client.subscribe(f.method, dep.substituteBridgePageClientIdentity(f.params, offer.deviceId ?? null), { onResponse: (r) => r.ok ? void post({ id: f.id, type: 'event', seq: ++seq, payload: r.result }) : void fail(f.id, r.error?.message ?? 'x'), onError: (e) => void fail(f.id, String(e?.message ?? e)) }, 30000)) } catch (e) { return fail(f.id, String(e?.message ?? e)) } }
  if (f.type === 'unsubscribe') { subs.get(f.id)?.close(); subs.delete(f.id); calls.push('unsub') } })
await page.addInitScript(() => { globalThis.orcaBridge = { postMessage: (j) => globalThis.postShell(j), onmessage: null } }); await page.goto(origin)
const box = () => page.locator('[contenteditable="true"][role="textbox"]').last()
const S = {
  tabs: async () => { const r = await client.call('session.tabs.list', { worktree: 'id:' + wt }); console.log('EV tabs', JSON.stringify(r.tabs.map((t) => ({ type: t.type, id: t.id, p: t.parentTabId, l: t.leafId, st: t.status, term: t.terminal, la: t.launchAgent, as: t.agentStatus && { a: t.agentStatus.agentType, m: t.agentStatus.mainAgent }, act: t.isActive })))) }, trim: (n) => { console.log('EV wt', wt) }, ready: () => box().waitFor(), wait: (t) => sleep(+t),
  text: async () => console.log('EV text', JSON.stringify(await page.evaluate(() => ({ box: document.querySelector('[data-testid=queued-box]')?.innerText, line: document.querySelector('[data-testid=kept-account]')?.innerText, all: document.body.innerText.slice(-700) })))),
  q: async () => console.log('EV box', JSON.stringify(await page.evaluate(() => document.querySelector('[data-testid=queued-box]')?.innerText ?? null)), JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[role=alert],[data-testid*=toast],[data-testid*=error]')].map((e) => e.innerText)))),
  type: async (t) => { await box().click(); await page.keyboard.insertText(t); await sleep(300); await page.locator('[role="button"][aria-label="Send message"],[aria-label="Send message"]').first().click(); await sleep(4500) },
  shot: async (n) => { await page.screenshot({ path: `${D}${n}.png` }) },
  press: async (t) => { await page.locator('[data-testid=kept-account] [role=button]').click(); await sleep(+(t ?? 6000)) },
  at: async () => { const t = +fs.readFileSync(D + 'at', 'utf8'); await page.locator('[data-testid=kept-account] [role=button]').waitFor(); await sleep(Math.max(0, t - Date.now())); await page.locator('[data-testid=kept-account] [role=button]').evaluate((e) => e.click()); console.log('EV pressed', Date.now()); await sleep(9000) },
  host: async (js) => { console.log('EV host', JSON.stringify(await host.evaluate(js))); await sleep(1500) },
  sh: async (c) => { const { execSync } = await import('node:child_process'); console.log('EV sh', String(execSync(c)).trim().slice(0, 300)); await sleep(500) },
  calls: () => console.log('EV calls', JSON.stringify(calls.filter((c) => /account/i.test(c)))),
  menu: async () => { await page.locator('[data-testid=queued-box] [aria-label="More actions"]').first().click(); await sleep(1500); console.log('EV menu', JSON.stringify(await page.evaluate(() => document.body.innerText.slice(-260)))) },
  meas: async (n) => { fs.writeFileSync(D + 'real-' + n + '.json', JSON.stringify(await page.evaluate('(' + fs.readFileSync(D + 'rig/meas.js', 'utf8') + ')("body")'), null, 1)); await page.screenshot({ path: D + 'shots/' + n + '.png' }) },
  label: async (t) => { await page.locator(`[aria-label="${t}"]`).first().click(); await sleep(1500) },
  body: async () => console.log('EV body', JSON.stringify(await page.evaluate(() => document.body.innerText.slice(-420)))),
  tap: async (t) => { await page.getByText(t, { exact: false }).first().click(); await sleep(1500) },
  html: async (n) => { fs.writeFileSync(D + n, await page.evaluate(() => document.querySelector('[data-testid=queued-box]')?.outerHTML ?? '')) },
  card: async () => console.log('EV card', JSON.stringify(await page.evaluate(() => { const g = [...document.querySelectorAll('[role=group][aria-label*="limit"]')].pop(); return g ? { text: g.innerText.split('\n').filter(Boolean), at: document.body.innerText.slice(-160) } : { none: document.body.innerText.slice(-300) } }))),
  cont: async () => { await page.getByRole('button', { name: 'Continue', exact: true }).last().click(); await sleep(6000) },
  size: async (w, h) => { await page.setViewportSize({ width: +w, height: +h }); await sleep(700) }
}
try { for (const s of list) { const [n, ...a] = s.split('|'); await S[n](...a) } } catch (e) { console.log('EV error', String(e).slice(0, 400)); await page.screenshot({ path: D + 'phone-error.png' }) }
clearTimeout(kill); client.dispose(); await br.close(); server.close(); process.exit(0)
