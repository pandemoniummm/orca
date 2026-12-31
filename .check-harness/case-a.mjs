#!/usr/bin/env node
/**
 * Case A: Login-shell environment re-read during a held automatic Antigravity switch.
 * - Unchanged re-read (3x chat, 3x terminal): goes on once on B.
 * - New FNM_MULTISHELL_PATH folder (+ new SSH_AUTH_SOCK / SSH_AGENT_PID on Linux/Mac) (3x chat, 3x terminal): goes on once on B.
 * - Real PATH change (3x): stops the automatic switch.
 * - Baseline compare (--mode compare on v1.4.328): unchanged re-read calls the switch off.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  BUILD_LABEL,
  OUT_DIR,
  WORK_DIR,
  OrcaApp,
  initGitRepo,
  log,
  readJsonl,
  seedAntigravityAccounts,
  sleep,
  waitFor
} from './lib-orca.mjs'

const isCompare = process.argv.includes('--mode') && process.argv[process.argv.indexOf('--mode') + 1] === 'compare'
const isSmoke = process.argv.includes('--smoke')

async function runSingleTrial({ trialName, surface, envMutation, expectContinue }) {
  const runDir = path.join(WORK_DIR, 'runs', `case-a-${trialName}`)
  fs.rmSync(runDir, { recursive: true, force: true })
  const repoDir = path.join(runDir, 'repo')
  initGitRepo(repoDir)

  const app = new OrcaApp(runDir, {
    repos: [repoDir],
    withInspector: true,
    enableLoginShell: true,
    inheritShellEnv: true,
    nativeChatAgy: surface === 'chat',
    surface
  })

  try {
    app.prepareDirs()
    app.seedOrcaData({ repos: [repoDir] })
    fs.writeFileSync(path.join(runDir, 'shell-mode.txt'), 'base\n', 'utf8')
    fs.writeFileSync(
      path.join(runDir, 'scenario.json'),
      JSON.stringify({
        accounts: {
          A: { limitOnTrigger: true, limitResetText: '96h0m0s' },
          B: { limitOnTrigger: false }
        }
      }),
      'utf8'
    )

    await app.start()

    const ids = await seedAntigravityAccounts(
      app,
      [
        { tag: 'a', sub: 'sub-a', name: 'Acct A' },
        { tag: 'b', sub: 'sub-b', name: 'Acct B' }
      ],
      'a'
    )

    // Warm initial login-shell capture
    await app.rpc('preflight.refreshAgents', { userInitiated: true }).catch(() => {})
    await sleep(400)

    const agyLog = path.join(runDir, 'agy-events.jsonl')
    const startIdx = app.inspector.events.length
    const holdId = `hold-${trialName}`

    await app.inspector.armHold({ id: holdId, kind: null, ms: 3200 })

    let convId = null
    let hostProof = { skipped: true }
    if (surface === 'terminal') {
      const term = await app.launchAgent('antigravity', { worktreeDir: repoDir, surface: 'terminal' })
      await waitFor(() => readJsonl(agyLog).find((e) => e.event === 'terminal/start' && e.account === 'A'), 20_000, 150, 'agy terminal start on A')
      hostProof = app.verifyTerminalHost()
      await sleep(300)
      await app.sendTerminal(term, 'Hello TRIGGER_LIMIT\r')
      const hitEv = await waitFor(
        () => readJsonl(agyLog).find((e) => e.event === 'terminal/quota_refusal' && e.account === 'A'),
        20_000,
        150,
        'agy terminal quota refusal on A'
      )
      convId = hitEv.conversationId
    } else {
      await app.launchAgent('antigravity', {
        worktreeDir: repoDir,
        surface: 'chat',
        prompt: 'Hello TRIGGER_LIMIT'
      })
      const hitEv = await waitFor(
        () => readJsonl(agyLog).find((e) => e.event === 'session/quota_refusal' && e.account === 'A'),
        25_000,
        150,
        'agy chat quota refusal on A'
      )
      convId = hitEv.sessionId
    }

    await app.inspector.waitEvent((e) => e.event === 'readHoldStart' && e.id === holdId, 20_000, startIdx, 'readHoldStart')

    const tag = `${Date.now()}`
    if (envMutation === 'unchanged') {
      fs.writeFileSync(path.join(runDir, 'shell-mode.txt'), 'base\n', 'utf8')
    } else if (envMutation === 'fnm-ssh') {
      fs.writeFileSync(path.join(runDir, 'shell-mode.txt'), `fnm:${tag}\n`, 'utf8')
    } else if (envMutation === 'path-real') {
      fs.writeFileSync(path.join(runDir, 'shell-mode.txt'), `path:${tag}\n`, 'utf8')
    }

    const beforeCapIdx = app.inspector.events.length
    await app.rpc('preflight.refreshAgents', { userInitiated: true }).catch(() => {})
    const capHit = await app.inspector
      .waitEvent((e) => e.event === 'shellEnvCaptured', 10_000, beforeCapIdx, 'shellEnvCaptured')
      .catch(() => null)

    await app.inspector.waitEvent((e) => e.event === 'readHoldEnd' && e.id === holdId, 10_000, startIdx, 'readHoldEnd')

    let continuedOnB = false
    let bConvId = null
    let bCount = 0

    if (expectContinue) {
      const bEv = await waitFor(
        () => {
          const evs = readJsonl(agyLog)
          if (surface === 'terminal') {
            return evs.find((e) => e.event === 'terminal/prompt' && e.account === 'B' && e.action === 'reply')
          }
          return evs.find((e) => e.event === 'session/reply' && e.account === 'B')
        },
        20_000,
        200,
        `continuation on B (${surface})`
      ).catch(() => null)
      await sleep(1500)
      const evs = readJsonl(agyLog)
      const bReplies =
        surface === 'terminal'
          ? evs.filter((e) => e.event === 'terminal/prompt' && e.account === 'B' && e.action === 'reply')
          : evs.filter((e) => e.event === 'session/reply' && e.account === 'B')
      bCount = bReplies.length
      continuedOnB = Boolean(bEv)
      bConvId = bEv ? (surface === 'terminal' ? bEv.conversationId : bEv.sessionId) : null
    } else {
      // On chat, check right after hold finishes (1.5s) BEFORE periodic retry ticks can start a brand-new attempt!
      await sleep(surface === 'chat' ? 1500 : 4500)
      const evs = readJsonl(agyLog)
      const bReplies =
        surface === 'terminal'
          ? evs.filter((e) => e.event === 'terminal/prompt' && e.account === 'B')
          : evs.filter((e) => e.event === 'session/reply' && e.account === 'B')
      bCount = bReplies.length
      continuedOnB = bCount > 0
    }

    const stillValidEvents = app.inspector.events.slice(startIdx).filter((e) => e.event === 'stillValid')
    const shellCapEvents = app.inspector.events.slice(startIdx).filter((e) => e.event === 'shellEnvCaptured')
    const agyList = await app.rpc('accounts.antigravityList', { runtime: 'host' })

    const pass = expectContinue
      ? continuedOnB && bCount === 1 && (!convId || bConvId === convId) && hostProof.ok !== false
      : !continuedOnB && bCount === 0 && hostProof.ok !== false

    const result = {
      trialName,
      build: BUILD_LABEL,
      os: process.platform,
      surface,
      envMutation,
      expectContinue,
      pass,
      convId,
      bConvId,
      sameConv: Boolean(convId && bConvId === convId),
      continuedOnB,
      bCount,
      selectedAfter: agyList?.selectedAccountId || null,
      acctAId: ids.a,
      acctBId: ids.b,
      shellEnvCapturedSeen: Boolean(capHit),
      shellCapEvents,
      stillValidEvents,
      hostProof
    }
    fs.writeFileSync(path.join(OUT_DIR, `case-a-${trialName}.json`), JSON.stringify(result, null, 2), 'utf8')
    log(`[case-a/${trialName}] pass=${pass} surface=${surface} mut=${envMutation} continuedOnB=${continuedOnB} bCount=${bCount} sameConv=${result.sameConv} shellCap=${Boolean(capHit)}`)
    return result
  } finally {
    await app.stop()
  }
}

async function main() {
  const trials = isSmoke
    ? [
        { trialName: 'smoke-unchanged-term', surface: 'terminal', envMutation: 'unchanged', expectContinue: true },
        { trialName: 'smoke-fnm-chat', surface: 'chat', envMutation: 'fnm-ssh', expectContinue: true },
        { trialName: 'smoke-path-stop', surface: 'terminal', envMutation: 'path-real', expectContinue: false }
      ]
    : isCompare
      ? [
          { trialName: 'v14328-unchanged-term-1', surface: 'terminal', envMutation: 'unchanged', expectContinue: false },
          { trialName: 'v14328-unchanged-term-2', surface: 'terminal', envMutation: 'unchanged', expectContinue: false },
          { trialName: 'v14328-unchanged-chat-1', surface: 'chat', envMutation: 'unchanged', expectContinue: false }
        ]
      : [
          { trialName: 'unchanged-term-1', surface: 'terminal', envMutation: 'unchanged', expectContinue: true },
          { trialName: 'unchanged-term-2', surface: 'terminal', envMutation: 'unchanged', expectContinue: true },
          { trialName: 'unchanged-term-3', surface: 'terminal', envMutation: 'unchanged', expectContinue: true },
          { trialName: 'unchanged-chat-1', surface: 'chat', envMutation: 'unchanged', expectContinue: true },
          { trialName: 'unchanged-chat-2', surface: 'chat', envMutation: 'unchanged', expectContinue: true },
          { trialName: 'unchanged-chat-3', surface: 'chat', envMutation: 'unchanged', expectContinue: true },
          { trialName: 'fnm-ssh-term-1', surface: 'terminal', envMutation: 'fnm-ssh', expectContinue: true },
          { trialName: 'fnm-ssh-term-2', surface: 'terminal', envMutation: 'fnm-ssh', expectContinue: true },
          { trialName: 'fnm-ssh-term-3', surface: 'terminal', envMutation: 'fnm-ssh', expectContinue: true },
          { trialName: 'fnm-ssh-chat-1', surface: 'chat', envMutation: 'fnm-ssh', expectContinue: true },
          { trialName: 'fnm-ssh-chat-2', surface: 'chat', envMutation: 'fnm-ssh', expectContinue: true },
          { trialName: 'fnm-ssh-chat-3', surface: 'chat', envMutation: 'fnm-ssh', expectContinue: true },
          { trialName: 'path-real-stop-1', surface: 'terminal', envMutation: 'path-real', expectContinue: false },
          { trialName: 'path-real-stop-2', surface: 'terminal', envMutation: 'path-real', expectContinue: false },
          { trialName: 'path-real-stop-3', surface: 'chat', envMutation: 'path-real', expectContinue: false }
        ]

  const results = []
  for (const t of trials) {
    try {
      results.push(await runSingleTrial(t))
    } catch (err) {
      log(`[case-a/${t.trialName}] ERROR: ${err.stack || err}`)
      const failObj = { ...t, build: BUILD_LABEL, os: process.platform, pass: false, error: String(err) }
      fs.writeFileSync(path.join(OUT_DIR, `case-a-${t.trialName}.json`), JSON.stringify(failObj, null, 2), 'utf8')
      results.push(failObj)
    }
  }

  const passed = results.filter((r) => r.pass).length
  const summary = {
    suite: isCompare ? 'case-a-compare-v14328' : 'case-a',
    build: BUILD_LABEL,
    os: process.platform,
    passed,
    total: results.length,
    results: results.map((r) => ({ trialName: r.trialName, pass: r.pass, continuedOnB: r.continuedOnB, bCount: r.bCount, sameConv: r.sameConv, error: r.error || null }))
  }
  fs.writeFileSync(path.join(OUT_DIR, 'summary-case-a.json'), JSON.stringify(summary, null, 2), 'utf8')
  log(`Case A finished: ${passed}/${results.length}`)
  process.exit(passed === results.length ? 0 : 1)
}

void main()
