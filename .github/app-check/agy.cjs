// Stand-in agent: speaks the chat protocol, reads the invented login on disk, answers or reports a spent quota.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto')
const RUN = process.env.QA_RUN, args = process.argv.slice(2)
const log = (o) => fs.appendFileSync(path.join(RUN, 'agy.jsonl'), JSON.stringify({ at: Date.now(), ...o }) + '\n')
const home = process.env.HOME || process.env.USERPROFILE
const who = () => { try { const t = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'utf8')); return /personal/.test(t.id_token_email) ? 'A' : /work/.test(t.id_token_email) ? 'B' : 'other' } catch { return 'none' } }
const ctrl = (a) => { try { return JSON.parse(fs.readFileSync(path.join(RUN, 'usage-control.json'), 'utf8')).accounts[a] ?? {} } catch { return {} } }
if (args.includes('--version') || args.includes('-v')) { console.log('agy 1.5.28'); process.exit(0) }
if (args.includes('usage') || args.includes('/usage')) {
  const a = who(), c = ctrl(a); log({ usage: a, c })
  if (c.usageStatus && c.usageStatus !== 200) { console.error('usage request failed: 500'); process.exit(1) }
  const left = Math.max(0, (100 - (c.usagePct ?? 5)) / 100), at = c.noReset ? undefined : new Date((c.resetAtSec ?? Date.now() / 1000 + 9e5) * 1000).toISOString()
  const b = (id, name, window) => ({ id, name, window, remaining_fraction: left, ...(at ? { reset_time: at } : {}) })
  console.log(JSON.stringify({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [{ name: 'Gemini', buckets: [b('gemini-weekly', 'Weekly', 'weekly')] }] } } })); process.exit(0)
}
if (!args.includes('acp')) process.exit(44)
const F = JSON.parse(fs.readFileSync(path.join(process.env.QA_WT, 'src/main/acp/fixtures/antigravity-v1.4.3-options.json'), 'utf8'))
F.initialize.agentInfo.version = '1.5.28'
const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
log({ start: who(), args })
const mine = who()
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  let m; try { m = JSON.parse(l) } catch { return }
  if (m.id === undefined || !m.method) return
  const ok = (result) => send({ id: m.id, result })
  if (m.method === 'initialize') return ok(F.initialize)
  if (m.method === 'session/new') return ok({ ...F.session, sessionId: crypto.randomUUID() })
  if (m.method === 'session/load' || m.method === 'session/resume') { const { sessionId, ...rest } = F.session; return ok(rest) }
  if (m.method === 'session/set_config_option') return ok({ configOptions: F.session.configOptions })
  if (m.method !== 'session/prompt') return ok({})
  const c = ctrl(mine), text = (m.params.prompt ?? []).map((p) => p.text ?? '').join(' ')
  const say = (t) => send({ method: 'session/update', params: { sessionId: m.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } } } })
  log({ prompt: mine, limited: !!c.limited, cont: /Continue where you left off/.test(text) })
  setTimeout(() => {
    if (c.limited) { const s = Math.round(c.resetAtSec - Date.now() / 1000); say('\u26a0 Weekly quota reached. Please upgrade your subscription to increase your limits.' + (c.noReset ? '' : ` Resets in ${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m${s % 60}s.`)) }
    else say('Fixed. The tax was rounded before the coupon came off, so I moved the rounding to the end.')
    ok({ stopReason: 'end_turn' })
  }, 900)
})
