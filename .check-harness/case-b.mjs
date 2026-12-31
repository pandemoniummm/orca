#!/usr/bin/env node
/**
 * Case B1:
 *   - OpenCode, Devin, and Muse terminal on account A, choose B, quit & start Orca -> back on A with same conversation.
 *   - A removed -> nothing starts, no other account is used.
 *   - One start setting typed with `~/` -> process gets the expanded folder, after the restart too.
 *
 * Case B2:
 *   - Same OpenCode, Devin, and Muse terminal sleeps, wakes, sleeps again BEFORE the next message, wakes -> still A, same conversation.
 *   - Once with a custom Claude agent -> keeps its own login and its settings (across Orca Claude account switch & double sleep/wake).
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  BUILD_LABEL,
  OUT_DIR,
  WORK_DIR,
  OrcaApp,
  createOpenCodeDb,
  initGitRepo,
  isPidAlive,
  log,
  readJsonl,
  sleep,
  waitFor
} from './lib-orca.mjs'

function writeProviderHomeCreds(homeDir, provider, which) {
  const xdgData = path.join(homeDir, '.local', 'share')
  const xdgConfig = path.join(homeDir, '.config')
  if (provider === 'opencode') {
    const dbPath = path.join(xdgData, 'opencode', 'opencode.db')
    try { fs.rmSync(path.dirname(dbPath), { recursive: true, force: true }) } catch {}
    createOpenCodeDb(dbPath, `opencode-key-${which}`)
  } else if (provider === 'devin') {
    const p = path.join(xdgData, 'devin', 'credentials.toml')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, `windsurf_api_key = "devin-key-${which}"\n`, 'utf8')
  } else if (provider === 'muse') {
    const p = path.join(xdgConfig, 'muse', 'auth.json')
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(
      p,
      JSON.stringify({ schema_version: 1, providers: { meta: { api_key: `muse-key-${which}` } } }, null, 2),
      'utf8'
    )
  }
}

function seedManagedDataAccountsOnDisk(userDataDir, homeDir, provider) {
  const idA = 'aaaaaaaa-0000-4000-8000-000000000001'
  const idB = 'bbbbbbbb-0000-4000-8000-000000000002'
  const provRoot = path.join(userDataDir, 'managed-data-accounts', provider)
  fs.mkdirSync(provRoot, { recursive: true })
  const integrations = provider === 'opencode' ? ['openai'] : provider === 'devin' ? ['devin'] : ['meta']
  for (const [id, which] of [
    [idA, 'a'],
    [idB, 'b']
  ]) {
    const profDir = path.join(provRoot, id)
    const dataDir = path.join(profDir, 'data')
    const stateDir = path.join(profDir, 'state')
    const cfgDir = path.join(profDir, 'config')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(stateDir, { recursive: true })
    fs.mkdirSync(cfgDir, { recursive: true })
    if (provider === 'opencode') {
      createOpenCodeDb(path.join(dataDir, 'opencode', 'opencode.db'), `opencode-key-${which}`)
    } else if (provider === 'devin') {
      const p = path.join(dataDir, 'devin', 'credentials.toml')
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, `windsurf_api_key = "devin-key-${which}"\n`, 'utf8')
    } else if (provider === 'muse') {
      const p = path.join(cfgDir, 'muse', 'auth.json')
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(
        p,
        JSON.stringify({ schema_version: 1, providers: { meta: { api_key: `muse-key-${which}` } } }, null, 2),
        'utf8'
      )
    }
  }
  const now = Date.now()
  fs.writeFileSync(
    path.join(provRoot, 'accounts.json'),
    JSON.stringify(
      {
        accounts: [
          { id: idA, label: `${provider}-A`, integrations, createdAt: now - 2000 },
          { id: idB, label: `${provider}-B`, integrations, createdAt: now - 1000 }
        ],
        activeAccountId: idA
      },
      null,
      2
    ),
    'utf8'
  )
  // Seed system home creds as 'sys' so accidental fallback is unmistakably detectable!
  writeProviderHomeCreds(homeDir, provider, 'sys')
  return { acctA: { id: idA }, acctB: { id: idB } }
}

async function runDataAgentSuite(provider) {
  const trialName = `case-b-${provider}`
  const runDir = path.join(WORK_DIR, 'runs', trialName)
  fs.rmSync(runDir, { recursive: true, force: true })
  const repoDir = path.join(runDir, 'repo')
  initGitRepo(repoDir)

  const envVarName = `${provider.toUpperCase()}_CUSTOM_DIR`
  const app = new OrcaApp(runDir, {
    repos: [repoDir],
    settings: {
      agentDefaultEnv: {
        [provider]: {
          [envVarName]: `~/tilde-${provider}-folder`
        }
      }
    }
  })

  try {
    app.prepareDirs()
    app.seedOrcaData({ repos: [repoDir] })
    const { acctA, acctB } = seedManagedDataAccountsOnDisk(app.userDataDir, app.appHomeDir, provider)
    await app.start()

    const evLog = path.join(runDir, `${provider}-events.jsonl`)
    const expectedExpandedDir = path.join(app.appHomeDir, `tilde-${provider}-folder`)

    // 1. Launch terminal on Account A
    const term = await app.launchAgent(provider, { worktreeDir: repoDir, surface: 'terminal' })
    const tabId = term.tabId

    const start1 = await waitFor(
      () => readJsonl(evLog).find((e) => e.event === 'start' && e.account === 'A'),
      25_000,
      150,
      `${provider} start 1 on A`
    )
    const hostProof = app.verifyTerminalHost()
    const convId = start1.sessionId
    const tildeExpandedInitial =
      Boolean(start1.customDirEnv) &&
      !String(start1.customDirEnv).startsWith('~/') &&
      path.resolve(start1.customDirEnv).toLowerCase() === path.resolve(expectedExpandedDir).toLowerCase()

    // Complete Turn 1 writing prior marker into Account A's data dir
    await app.sendTerminal(term, `Turn 1 WRITE_PRIOR:blue_${provider}\r`)
    await waitFor(
      () => readJsonl(evLog).some((e) => e.event === 'turn' && e.account === 'A' && e.priorNow === `blue_${provider}`),
      20_000,
      150,
      `${provider} turn 1 with prior marker`
    )
    await sleep(500)

    // 2. Select Account B while terminal on A is running
    await app.rpc('accounts.selectData', { provider, accountId: acctB.id })
    await sleep(400)

    // 3. B2: Double sleep -> wake -> sleep BEFORE next message -> wake!
    await app.rpc('worktree.sleep', { worktree: `path:${repoDir}` })
    await waitFor(() => !isPidAlive(start1.pid), 15_000, 150, `${provider} slept #1`)
    await sleep(600)

    const countBeforeWake1 = readJsonl(evLog).filter((e) => e.event === 'start').length
    await app.wakeWorktree(repoDir, tabId)
    const startWake1 = await waitFor(
      () => {
        const starts = readJsonl(evLog).filter((e) => e.event === 'start')
        return starts.length > countBeforeWake1 ? starts[starts.length - 1] : null
      },
      25_000,
      200,
      `${provider} wake #1`
    )
    await sleep(800)

    // Sleep #2 immediately BEFORE sending any next message!
    await app.rpc('worktree.sleep', { worktree: `path:${repoDir}` })
    await waitFor(() => !isPidAlive(startWake1.pid), 15_000, 150, `${provider} slept #2`)
    await sleep(600)

    const countBeforeWake2 = readJsonl(evLog).filter((e) => e.event === 'start').length
    await app.wakeWorktree(repoDir, tabId)
    const startWake2 = await waitFor(
      () => {
        const starts = readJsonl(evLog).filter((e) => e.event === 'start')
        return starts.length > countBeforeWake2 ? starts[starts.length - 1] : null
      },
      25_000,
      200,
      `${provider} wake #2`
    )
    await sleep(600)

    const doubleSleepOk =
      startWake1.account === 'A' &&
      startWake1.sessionId === convId &&
      startWake1.priorBefore === `blue_${provider}` &&
      startWake2.account === 'A' &&
      startWake2.sessionId === convId &&
      startWake2.priorBefore === `blue_${provider}`

    // 4. B1: Quit and cold-start Orca (B is still selected) -> restores on A with same conv AND expanded ~/!
    const countBeforeCold = readJsonl(evLog).filter((e) => e.event === 'start').length
    await app.quitClean()
    app.stopOwnTerminalHost()
    await sleep(1200)
    await app.launchElectron()
    await app.wakeWorktree(repoDir, tabId)

    const startCold = await waitFor(
      () => {
        const starts = readJsonl(evLog).filter((e) => e.event === 'start')
        return starts.length > countBeforeCold ? starts[starts.length - 1] : null
      },
      25_000,
      200,
      `${provider} cold restart restore`
    )
    const hostProofAfterRestart = app.verifyTerminalHost()
    await sleep(500)

    const tildeExpandedAfterRestart =
      Boolean(startCold.customDirEnv) &&
      !String(startCold.customDirEnv).startsWith('~/') &&
      path.resolve(startCold.customDirEnv).toLowerCase() === path.resolve(expectedExpandedDir).toLowerCase()
    const coldRestoreOk =
      startCold.account === 'A' &&
      startCold.sessionId === convId &&
      startCold.priorBefore === `blue_${provider}`

    // 5. B1: Remove Account A -> sleep, remove A, try to wake -> NOTHING starts, NO other account used!
    await app.rpc('worktree.sleep', { worktree: `path:${repoDir}` })
    await waitFor(() => !isPidAlive(startCold.pid), 15_000, 150, `${provider} slept before remove`)
    await sleep(400)

    await app.rpc('accounts.removeData', { provider, accountId: acctA.id })
    await sleep(400)

    const countBeforeRemovedWake = readJsonl(evLog).filter((e) => e.event === 'start').length
    let wakeError = null
    try {
      await app.wakeWorktree(repoDir, tabId)
    } catch (err) {
      wakeError = String(err)
    }
    await sleep(4000)
    const countAfterRemovedWake = readJsonl(evLog).filter((e) => e.event === 'start').length
    const toastsAfterRemoved = await app.readToasts()
    const removedStartsZero = countAfterRemovedWake === countBeforeRemovedWake

    const pass =
      coldRestoreOk &&
      tildeExpandedInitial &&
      tildeExpandedAfterRestart &&
      removedStartsZero &&
      doubleSleepOk &&
      hostProof.ok !== false &&
      hostProofAfterRestart.ok !== false

    const res = {
      trialName,
      provider,
      build: BUILD_LABEL,
      os: process.platform,
      pass,
      convId,
      coldRestoreOk,
      tildeExpandedInitial,
      tildeExpandedAfterRestart,
      initialCustomDir: start1.customDirEnv,
      afterRestartCustomDir: startCold.customDirEnv,
      expectedExpandedDir,
      doubleSleepOk,
      wake1: { account: startWake1.account, sessionId: startWake1.sessionId, prior: startWake1.priorBefore },
      wake2: { account: startWake2.account, sessionId: startWake2.sessionId, prior: startWake2.priorBefore },
      cold: { account: startCold.account, sessionId: startCold.sessionId, prior: startCold.priorBefore },
      removedStartsZero,
      startsDeltaAfterRemove: countAfterRemovedWake - countBeforeRemovedWake,
      wakeError,
      toastsAfterRemoved,
      hostProof,
      hostProofAfterRestart
    }
    fs.writeFileSync(path.join(OUT_DIR, `${trialName}.json`), JSON.stringify(res, null, 2), 'utf8')
    log(`[${trialName}] pass=${pass} cold=${coldRestoreOk} tilde=${tildeExpandedInitial}/${tildeExpandedAfterRestart} dblSleep=${doubleSleepOk} removedZero=${removedStartsZero}`)
    return res
  } finally {
    try {
      const claudeLog = path.join(runDir, 'claude-events.jsonl')
      if (fs.existsSync(claudeLog)) {
        fs.copyFileSync(claudeLog, path.join(OUT_DIR, `${trialName}-events.jsonl`))
      }
    } catch {}
    await app.stop()
  }
}

async function runCustomClaudeB2() {
  const trialName = 'case-b2-custom-claude'
  const runDir = path.join(WORK_DIR, 'runs', trialName)
  fs.rmSync(runDir, { recursive: true, force: true })
  const repoDir = path.join(runDir, 'repo')
  initGitRepo(repoDir)

  const app = new OrcaApp(runDir, {
    repos: [repoDir],
    settings: {
      claudeAccountSwitchRunningSessions: 'restart',
      customCliAgents: [
        {
          id: 'my-custom-claude',
          name: 'My Custom Claude',
          command: 'claude',
          args: ['--model', 'custom-pin-model'],
          hookPreset: 'claude-hooks',
          env: {
            CLAUDE_CONFIG_DIR: '~/custom-claude-home',
            CUSTOM_AGENT_FLAG: '~/custom-flag-dir'
          }
        }
      ]
    }
  })

  try {
    app.prepareDirs()
    app.seedOrcaData({
      repos: [repoDir],
      claudeAccounts: [
        { tag: 'a', id: 'claude-acct-a', email: 'claude-a@example.invalid', name: 'Claude A' },
        { tag: 'b', id: 'claude-acct-b', email: 'claude-b@example.invalid', name: 'Claude B' }
      ],
      activeClaudeId: 'claude-acct-a'
    })
    const customHome = path.join(app.appHomeDir, 'custom-claude-home')
    fs.rmSync(customHome, { recursive: true, force: true })
    fs.mkdirSync(customHome, { recursive: true })
    fs.writeFileSync(
      path.join(customHome, '.claude.json'),
      JSON.stringify({
        oauthAccount: {
          accountUuid: 'custom-uuid-1',
          emailAddress: 'claude-custom@example.invalid',
          organizationUuid: 'custom-org-1',
          organizationName: 'Custom Org'
        },
        hasCompletedOnboarding: true
      }),
      'utf8'
    )

    await app.start()

    const claudeLog = path.join(runDir, 'claude-events.jsonl')
    const launched = await app.rpc('customCliAgent.launch', {
      worktree: `path:${repoDir}`,
      agent: 'my-custom-claude',
      presentation: 'focused'
    })
    const paneKey = launched?.paneKey || launched?.terminal?.paneKey
    const tabId = launched?.tabId || launched?.terminal?.tabId || (paneKey ? paneKey.split(':')[0] : null)
    const ptyFound = await waitFor(
      async () => {
        const ptys = await app.listPtys()
        return ptys.find((p) => (paneKey && p.paneKey === paneKey) || (launched?.ptyId && p.id === launched.ptyId)) || ptys[0] || null
      },
      20_000,
      150,
      'custom claude PTY'
    )
    const ptyId = ptyFound.id

    const start1 = await waitFor(
      () => readJsonl(claudeLog).find((e) => e.event === 'start'),
      25_000,
      150,
      'custom claude initial start'
    )
    const hostProof = app.verifyTerminalHost()
    const convId = start1.conversationId
    const expectedCustomHome = path.resolve(customHome).toLowerCase()
    const expectedFlagDir = path.resolve(path.join(app.appHomeDir, 'custom-flag-dir')).toLowerCase()

    const checkEntry = (ev) => ({
      ownAccount: ev.account === 'Custom',
      ownConfigDir: path.resolve(ev.configDir || '').toLowerCase() === expectedCustomHome,
      ownModel: ev.model === 'custom-pin-model',
      ownFlagExpanded:
        Boolean(ev.customFlag) &&
        !String(ev.customFlag).startsWith('~/') &&
        path.resolve(ev.customFlag).toLowerCase() === expectedFlagDir,
      sameConv: ev.conversationId === convId
    })

    const initialCheck = checkEntry(start1)

    await app.writePty(ptyId, 'Hello custom claude turn 1\r')
    await waitFor(() => readJsonl(claudeLog).some((e) => e.event === 'prompt'), 15_000, 150, 'custom claude turn 1')
    await sleep(400)

    await app.rpc('accounts.selectClaude', { accountId: 'claude-acct-b', runningSessions: 'restart' })
    await sleep(2500)
    const movedToB = readJsonl(claudeLog).some((e) => e.event === 'start' && e.account === 'B')

    await app.rpc('worktree.sleep', { worktree: `path:${repoDir}` })
    await waitFor(() => !isPidAlive(start1.pid), 15_000, 150, 'custom claude slept #1')
    await sleep(500)

    const countBeforeWake1 = readJsonl(claudeLog).filter((e) => e.event === 'start').length
    await app.wakeWorktree(repoDir, tabId)
    const startWake1 = await waitFor(
      () => {
        const starts = readJsonl(claudeLog).filter((e) => e.event === 'start')
        return starts.length > countBeforeWake1 ? starts[starts.length - 1] : null
      },
      25_000,
      200,
      'custom claude wake #1'
    )
    await sleep(600)

    await app.rpc('worktree.sleep', { worktree: `path:${repoDir}` })
    await waitFor(() => !isPidAlive(startWake1.pid), 15_000, 150, 'custom claude slept #2')
    await sleep(500)

    const countBeforeWake2 = readJsonl(claudeLog).filter((e) => e.event === 'start').length
    await app.wakeWorktree(repoDir, tabId)
    const startWake2 = await waitFor(
      () => {
        const starts = readJsonl(claudeLog).filter((e) => e.event === 'start')
        return starts.length > countBeforeWake2 ? starts[starts.length - 1] : null
      },
      25_000,
      200,
      'custom claude wake #2'
    )

    const wake1Check = checkEntry(startWake1)
    const wake2Check = checkEntry(startWake2)
    const allTrue = (o) => Object.values(o).every(Boolean)
    const pass =
      allTrue(initialCheck) &&
      !movedToB &&
      allTrue(wake1Check) &&
      allTrue(wake2Check) &&
      hostProof.ok !== false

    const res = {
      trialName,
      build: BUILD_LABEL,
      os: process.platform,
      pass,
      convId,
      movedToB,
      initialCheck,
      wake1Check,
      wake2Check,
      hostProof
    }
    fs.writeFileSync(path.join(OUT_DIR, `${trialName}.json`), JSON.stringify(res, null, 2), 'utf8')
    log(`[${trialName}] pass=${pass} movedToB=${movedToB} init=${JSON.stringify(initialCheck)} wake2=${JSON.stringify(wake2Check)}`)
    return res
  } finally {
    try {
      const claudeLog = path.join(runDir, 'claude-events.jsonl')
      if (fs.existsSync(claudeLog)) {
        fs.copyFileSync(claudeLog, path.join(OUT_DIR, `${trialName}-events.jsonl`))
      }
    } catch {}
    await app.stop()
  }
}

async function main() {
  const results = []
  for (const provider of ['opencode', 'devin', 'muse']) {
    try {
      results.push(await runDataAgentSuite(provider))
    } catch (err) {
      log(`[case-b-${provider}] ERROR: ${err.stack || err}`)
      const failObj = { trialName: `case-b-${provider}`, provider, build: BUILD_LABEL, os: process.platform, pass: false, error: String(err) }
      fs.writeFileSync(path.join(OUT_DIR, `case-b-${provider}.json`), JSON.stringify(failObj, null, 2), 'utf8')
      results.push(failObj)
    }
  }
  try {
    results.push(await runCustomClaudeB2())
  } catch (err) {
    log(`[case-b2-custom-claude] ERROR: ${err.stack || err}`)
    const failObj = { trialName: 'case-b2-custom-claude', build: BUILD_LABEL, os: process.platform, pass: false, error: String(err) }
    fs.writeFileSync(path.join(OUT_DIR, 'case-b2-custom-claude.json'), JSON.stringify(failObj, null, 2), 'utf8')
    results.push(failObj)
  }

  const passed = results.filter((r) => r.pass).length
  const summary = {
    suite: 'case-b',
    build: BUILD_LABEL,
    os: process.platform,
    passed,
    total: results.length,
    results: results.map((r) => ({ trialName: r.trialName, pass: r.pass, error: r.error || null }))
  }
  fs.writeFileSync(path.join(OUT_DIR, 'summary-case-b.json'), JSON.stringify(summary, null, 2), 'utf8')
  log(`Case B finished: ${passed}/${results.length}`)
  process.exit(passed === results.length ? 0 : 1)
}

void main()
