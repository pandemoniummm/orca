#!/usr/bin/env node
/**
 * Case C: Two Claude account switches in a row while background terminals restart.
 *   - 3x second switch = Keep -> none moves to C (0 on C).
 *   - 3x second switch = Move all (restart) -> all 4 move to C with same conversation IDs.
 *
 * Case D: Claude, Codex, Antigravity with an editor open on their own prompt file.
 *   - Manual AND automatic switches leave terminal & editor running, message shows, unsaved text intact.
 *   - After closing the editor, next restart / limit moves to B with same conversation ID.
 *   - Windows includes classic Notepad (C:\Windows\System32\notepad.exe) as well as vim.exe!
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  BUILD_LABEL,
  IS_WIN,
  NOTEPAD_CTL,
  OUT_DIR,
  WORK_DIR,
  OrcaApp,
  addGitWorktree,
  initGitRepo,
  isPidAlive,
  log,
  readJsonl,
  seedAntigravityAccounts,
  sleep,
  waitFor
} from './lib-orca.mjs'

async function runCaseCTrial(trialIdx, secondAction) {
  const trialName = `case-c-${secondAction}-${trialIdx}`
  const runDir = path.join(WORK_DIR, 'runs', trialName)
  fs.rmSync(runDir, { recursive: true, force: true })
  const mainRepo = path.join(runDir, 'repo-main')
  const bgWt = path.join(runDir, 'repo-bg')
  initGitRepo(mainRepo)
  addGitWorktree(mainRepo, bgWt, 'bg-branch')

  const app = new OrcaApp(runDir, {
    repos: [mainRepo],
    extraEnv: {
      CHECK_CLAUDE_STOP_DELAY_MS: '1500'
    },
    settings: {
      // Keep window policy 'keep' so the renderer does not send a second 'restart' after our RPC sends 'keep'.
      claudeAccountSwitchRunningSessions: 'keep'
    }
  })

  try {
    app.prepareDirs()
    app.seedOrcaData({
      repos: [mainRepo],
      claudeAccounts: [
        { tag: 'z', id: 'claude-acct-z', email: 'claude-z@example.invalid', name: 'Claude Z' },
        { tag: 'b', id: 'claude-acct-b', email: 'claude-b@example.invalid', name: 'Claude B' },
        { tag: 'c', id: 'claude-acct-c', email: 'claude-c@example.invalid', name: 'Claude C' }
      ],
      activeClaudeId: 'claude-acct-z'
    })

    await app.start()

    const claudeLog = path.join(runDir, 'claude-events.jsonl')
    const createdTerms = []
    for (let i = 0; i < 4; i++) {
      const t = await app.launchAgent('claude', {
        worktreeDir: bgWt,
        surface: 'terminal',
        presentation: 'background'
      })
      createdTerms.push(t)
    }

    await waitFor(
      () => readJsonl(claudeLog).filter((e) => e.event === 'start' && e.account === 'Z').length >= 4,
      30_000,
      200,
      '4 Claude terminals started on Z'
    )
    const hostProof = app.verifyTerminalHost()
    for (let i = 0; i < createdTerms.length; i++) {
      await app.sendTerminal(createdTerms[i], `Turn 1 pane ${i}\r`)
    }
    await waitFor(
      () => readJsonl(claudeLog).filter((e) => e.event === 'hook' && e.eventName === 'Stop' && e.account === 'Z').length >= 8,
      25_000,
      200,
      '4 Claude terminals finished turn 1 on Z'
    )
    const initialStarts = readJsonl(claudeLog).filter((e) => e.event === 'start' && e.account === 'Z')
    const initialConvIds = new Set(initialStarts.map((e) => e.conversationId))

    // Switch 1: Z -> B with restart on unheld background terminals
    const stateBefore1 = await app.page.evaluate(() => window.api.claudeAccounts.list({ runtime: 'host' }))
    const stateAfter1 = await app.page.evaluate(() => window.api.claudeAccounts.select({ accountId: 'claude-acct-b', runtime: 'host' }))
    const sw1 = app.page.evaluate(
      ({ b, a }) =>
        window.api.claudeAccounts.moveUnheldRunningSessions({
          change: {
            target: { runtime: 'host' },
            before: { state: b, accountId: 'claude-acct-z' },
            after: { state: a, accountId: 'claude-acct-b' },
            runningSessions: 'restart'
          },
          heldPtyIds: []
        }),
      { b: stateBefore1, a: stateAfter1 }
    )
    await waitFor(
      () => readJsonl(claudeLog).some((e) => e.event === 'stopping'),
      15_000,
      50,
      'first Claude terminal stopping during switch 1'
    )
    await sleep(300)

    // Switch 2: B -> C with either 'keep' or 'restart'
    const stateAfter2 = await app.page.evaluate(() => window.api.claudeAccounts.select({ accountId: 'claude-acct-c', runtime: 'host' }))
    const sw2 = app.page.evaluate(
      ({ b, a, act }) =>
        window.api.claudeAccounts.moveUnheldRunningSessions({
          change: {
            target: { runtime: 'host' },
            before: { state: b, accountId: 'claude-acct-b' },
            after: { state: a, accountId: 'claude-acct-c' },
            runningSessions: act
          },
          heldPtyIds: []
        }),
      { b: stateAfter1, a: stateAfter2, act: secondAction }
    )
    await Promise.all([sw1.catch(() => null), sw2.catch(() => null)])

    if (secondAction === 'restart') {
      await waitFor(
        () => {
          const evs = readJsonl(claudeLog)
          const startsC = evs.filter((e) => e.event === 'start' && e.account === 'C')
          const uniqueConvs = new Set(startsC.map((e) => e.conversationId))
          return uniqueConvs.size >= 4
        },
        35_000,
        250,
        'all 4 Claude terminals moved to C'
      ).catch(() => {})
      await sleep(2000)
    } else {
      await sleep(8000)
    }

    const evs = readJsonl(claudeLog)
    const startsOnC = evs.filter((e) => e.event === 'start' && e.account === 'C')
    const startsOnB = evs.filter((e) => e.event === 'start' && e.account === 'B')
    const uniqueConvsOnC = [...new Set(startsOnC.map((e) => e.conversationId))]
    const allCMatchedInitial = uniqueConvsOnC.every((id) => initialConvIds.has(id))
    const byConv = {}
    for (const cid of initialConvIds) {
      const stops = evs.filter((e) => e.conversationId === cid && e.event === 'stopping').length
      const startsAfter = evs.filter((e) => e.conversationId === cid && e.event === 'start' && e.resumed === true).map((e) => e.account)
      byConv[cid] = { stops, startsAfter }
    }
    const stayedOnZ = Object.values(byConv).filter((x) => x.stops === 0 && x.startsAfter.length === 0).length
    const startedTwice = Object.values(byConv).filter((x) => x.startsAfter.length > 1).length

    // In Keep: at most the 1 pane that had ALREADY begun stopping before Keep arrived finishes once; all waiting panes (3+) stay untouched on Z!
    // In Move all (restart): all 4 move to C with same conversation IDs (0 stayed on Z); an in-flight pane requeued by selectionEpoch bump is allowed.
    const pass =
      secondAction === 'keep'
        ? stayedOnZ >= 3 && startedTwice === 0 && startsOnB.length === 0 && hostProof.ok !== false
        : uniqueConvsOnC.length === 4 && stayedOnZ === 0 && allCMatchedInitial && hostProof.ok !== false

    const res = {
      trialName,
      build: BUILD_LABEL,
      os: process.platform,
      secondAction,
      pass,
      initialCount: initialConvIds.size,
      stayedOnZ,
      startedTwice,
      startsOnBCount: startsOnB.length,
      startsOnCCount: startsOnC.length,
      uniqueConvsOnCCount: uniqueConvsOnC.length,
      allCMatchedInitial,
      byConv,
      hostProof
    }
    fs.writeFileSync(path.join(OUT_DIR, `${trialName}.json`), JSON.stringify(res, null, 2), 'utf8')
    log(`[${trialName}] pass=${pass} stayedZ=${stayedOnZ} onB=${startsOnB.length} onC=${startsOnC.length} uniqueC=${uniqueConvsOnC.length} twice=${startedTwice}`)
    return res
  } finally {
    await app.stop()
  }
}

async function runCaseDTrial({ agent, switchMode, editorMode }) {
  const trialName = `case-d-${agent}-${switchMode}-${editorMode}`
  const runDir = path.join(WORK_DIR, 'runs', trialName)
  fs.rmSync(runDir, { recursive: true, force: true })
  const repoDir = path.join(runDir, 'repo')
  initGitRepo(repoDir)

  const app = new OrcaApp(runDir, {
    repos: [repoDir],
    settings: {
      claudeAccountSwitchRunningSessions: 'restart',
      codexShareHistoryAcrossAccounts: true
    }
  })

  try {
    app.prepareDirs()
    if (agent === 'claude') {
      app.seedOrcaData({
        repos: [repoDir],
        claudeAccounts: [
          { tag: 'a', id: 'claude-acct-a', email: 'claude-a@example.invalid', name: 'Claude A' },
          { tag: 'b', id: 'claude-acct-b', email: 'claude-b@example.invalid', name: 'Claude B' }
        ],
        activeClaudeId: 'claude-acct-a'
      })
    } else if (agent === 'codex') {
      app.seedOrcaData({
        repos: [repoDir],
        codexAccounts: [
          { id: 'codex-acct-a', email: 'codex-a@example.invalid', sub: 'sub-codex-a', provId: 'acct_fake_a', name: 'Codex A' },
          { id: 'codex-acct-b', email: 'codex-b@example.invalid', sub: 'sub-codex-b', provId: 'acct_fake_b', name: 'Codex B' }
        ],
        activeCodexId: 'codex-acct-a'
      })
    } else {
      app.seedOrcaData({ repos: [repoDir] })
      fs.writeFileSync(
        path.join(runDir, 'scenario.json'),
        JSON.stringify({
          accounts: {
            A: { limitOnToken: 'HIT_LIMIT', limitResetText: '96h0m0s' },
            B: { limitOnToken: null }
          }
        }),
        'utf8'
      )
    }

    await app.start()

    let agyIds = null
    if (agent === 'antigravity') {
      agyIds = await seedAntigravityAccounts(
        app,
        [
          { tag: 'a', sub: 'sub-a', name: 'Acct A' },
          { tag: 'b', sub: 'sub-b', name: 'Acct B' }
        ],
        'a'
      )
    }

    const logFile = path.join(runDir, agent === 'antigravity' ? 'agy-events.jsonl' : `${agent}-events.jsonl`)
    const term = await app.launchAgent(agent, { worktreeDir: repoDir, surface: 'terminal' })

    const startEv = await waitFor(
      () =>
        readJsonl(logFile).find(
          (e) => (e.event === 'start' || e.event === 'terminal/start') && e.account === 'A'
        ),
      25_000,
      150,
      `${agent} start on A`
    )
    const agentPid = startEv.pid
    const convBefore = startEv.conversationId
    const hostProof = app.verifyTerminalHost()

    await app.sendTerminal(term, `Turn 1 for ${agent}\r`)
    await waitFor(
      () =>
        readJsonl(logFile).some(
          (e) => (e.event === 'prompt' || e.event === 'terminal/prompt') && e.account === 'A'
        ),
      20_000,
      150,
      `${agent} turn 1 on A`
    )
    await sleep(400)

    const unsavedToken = `UNSAVED_DRAFT_${agent}_${switchMode}_${editorMode}`
    await app.sendTerminal(term, `OPEN_EDITOR:${editorMode}\r`)
    const edEv = await waitFor(
      () =>
        readJsonl(logFile).find(
          (e) => e.event === 'editor_opened' || e.event === 'terminal/editor_opened'
        ),
      20_000,
      150,
      `${agent} prompt editor opened`
    )
    const editorPid = edEv.editorPid
    const promptFile = edEv.promptFile
    await sleep(600)

    if (editorMode === 'notepad') {
      const r = spawnSync(NOTEPAD_CTL, ['inject', String(editorPid), unsavedToken], {
        encoding: 'utf8',
        timeout: 15_000
      })
      if (r.status !== 0) throw new Error(`win-notepad-ctl inject failed: ${r.stderr} ${r.stdout}`)
    } else {
      await app.sendTerminal(term, `i${unsavedToken}\x1b`)
      await sleep(500)
    }

    const diskBefore = fs.existsSync(promptFile) ? fs.readFileSync(promptFile, 'utf8') : ''
    const unsavedAbsentOnDiskBefore = !diskBefore.includes(unsavedToken)

    if (switchMode === 'manual') {
      if (agent === 'claude') {
        await app.rpc('accounts.selectClaude', { accountId: 'claude-acct-b', runningSessions: 'restart' })
      } else if (agent === 'codex') {
        await app.page.evaluate(() => window.api.codexAccounts.select({ accountId: 'codex-acct-b', runtime: 'host' }))
        const codexDlg = app.page.locator('[role="dialog"]:visible').filter({ hasText: /Codex account switched|Restart/i }).first()
        if (await codexDlg.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) {
          await codexDlg
            .locator('button:visible:not([disabled])')
            .filter({ hasText: /^Restart$|Restart all|Restart now/i })
            .first()
            .click({ force: true })
            .catch(() => {})
        }
      } else {
        await app.rpc('accounts.antigravitySelect', {
          target: { runtime: 'host' },
          accountId: agyIds.b,
          runningSessions: 'restart'
        })
      }
    } else {
      fs.writeFileSync(path.join(runDir, 'fire-limit'), '1\n', 'utf8')
      await waitFor(
        () =>
          readJsonl(logFile).some(
            (e) => e.event === 'editor_open_limit_fired' || e.event === 'terminal/editor_open_limit_fired'
          ),
        10_000,
        100,
        `${agent} editor_open_limit_fired`
      )
    }

    const heldToast = await waitFor(
      async () => {
        const toasts = await app.readToasts()
        return toasts.find((t) => /wasn.?t moved|unsent text|editor|not moved/i.test(t)) || null
      },
      12_000,
      200,
      `${agent} held toast`
    ).catch(() => null)
    const allToastsAfterSwitch = await app.readToasts()

    const agentAliveAfterSwitch = isPidAlive(agentPid)
    const editorAliveAfterSwitch = isPidAlive(editorPid)
    const diskAfterSwitch = fs.existsSync(promptFile) ? fs.readFileSync(promptFile, 'utf8') : ''
    const diskStillUnsaved = !diskAfterSwitch.includes(unsavedToken)

    let notepadTextIntact = null
    if (editorMode === 'notepad') {
      const r = spawnSync(NOTEPAD_CTL, ['read', String(editorPid)], { encoding: 'utf8', timeout: 10_000 })
      notepadTextIntact = (r.stdout || '').includes(unsavedToken)
    }

    if (editorMode === 'notepad') {
      const r = spawnSync(NOTEPAD_CTL, ['save-close', String(editorPid)], { encoding: 'utf8', timeout: 10_000 })
      if (r.status !== 0) throw new Error(`win-notepad-ctl save-close failed: ${r.stderr}`)
    } else {
      await app.sendTerminal(term, '\x1b:wq\r')
    }

    const closedEv = await waitFor(
      () =>
        readJsonl(logFile).find(
          (e) => e.event === 'editor_closed' || e.event === 'terminal/editor_closed'
        ),
      15_000,
      150,
      `${agent} editor closed`
    )
    const unsavedTextDeliveredToPrompt = String(closedEv.text || '').includes(unsavedToken)

    await waitFor(
      () =>
        readJsonl(logFile).some(
          (e) =>
            (e.event === 'prompt' || e.event === 'terminal/prompt') &&
            e.account === 'A' &&
            String(e.text || e.promptPreview || '').includes(unsavedToken)
        ),
      15_000,
      150,
      `${agent} saved text sent on A`
    )
    await sleep(500)

    if (switchMode === 'auto') {
      await app.sendTerminal(term, 'Follow up HIT_LIMIT\r')
    } else if (agent === 'claude') {
      await app.page.evaluate(() => window.api.claudeAccounts.select({ accountId: 'claude-acct-a', runtime: 'host' }))
      await sleep(300)
      const stateA = await app.page.evaluate(() => window.api.claudeAccounts.list({ runtime: 'host' }))
      await app.page.evaluate(() => window.api.claudeAccounts.select({ accountId: 'claude-acct-b', runtime: 'host' }))
      await sleep(300)
      const stateB = await app.page.evaluate(() => window.api.claudeAccounts.list({ runtime: 'host' }))
      await app.page.evaluate(
        ({ b, a }) =>
          window.api.claudeAccounts.moveUnheldRunningSessions({
            change: {
              target: { runtime: 'host' },
              before: { state: b, accountId: 'claude-acct-a' },
              after: { state: a, accountId: 'claude-acct-b' },
              runningSessions: 'restart'
            },
            heldPtyIds: []
          }),
        { b: stateA, a: stateB }
      )
    } else if (agent === 'codex') {
      await app.page.evaluate(() => window.api.codexAccounts.select({ accountId: 'codex-acct-a', runtime: 'host' }))
      await sleep(800)
      await app.page.evaluate(() => window.api.codexAccounts.select({ accountId: 'codex-acct-b', runtime: 'host' }))
      const codexDlg = app.page.locator('[role="dialog"]:visible').filter({ hasText: /Codex account switched|Restart/i }).first()
      if (await codexDlg.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) {
        await codexDlg
          .locator('button:visible:not([disabled])')
          .filter({ hasText: /^Restart$|Restart all|Restart now/i })
          .first()
          .click({ force: true })
          .catch(() => {})
      }
    } else {
      const toastRestartBtn = app.page
        .locator('[data-sonner-toast] button:visible, [role="dialog"] button:visible')
        .filter({ hasText: /^Restart/i })
        .first()
      if (await toastRestartBtn.isVisible().catch(() => false)) {
        await toastRestartBtn.click({ force: true })
      } else {
        await app.rpc('accounts.antigravitySelect', {
          target: { runtime: 'host' },
          accountId: agyIds.a,
          runningSessions: 'keep'
        })
        await sleep(1000)
        await app.rpc('accounts.antigravitySelect', {
          target: { runtime: 'host' },
          accountId: agyIds.b,
          runningSessions: 'restart'
        })
      }
    }

    const movedEv = await waitFor(
      () =>
        readJsonl(logFile).find(
          (e) => (e.event === 'start' || e.event === 'terminal/start') && e.account === 'B'
        ),
      20_000,
      200,
      `${agent} moved to B after editor close`
    ).catch(() => null)

    const movedOnB = Boolean(movedEv)
    const convAfter = movedEv?.conversationId || null
    const sameConv = Boolean(convBefore && convAfter && convBefore === convAfter)

    const pass =
      unsavedAbsentOnDiskBefore &&
      agentAliveAfterSwitch &&
      editorAliveAfterSwitch &&
      Boolean(heldToast) &&
      diskStillUnsaved &&
      (editorMode !== 'notepad' || notepadTextIntact === true) &&
      unsavedTextDeliveredToPrompt &&
      movedOnB &&
      sameConv &&
      hostProof.ok !== false

    const res = {
      trialName,
      build: BUILD_LABEL,
      os: process.platform,
      agent,
      switchMode,
      editorMode,
      pass,
      agentAliveAfterSwitch,
      editorAliveAfterSwitch,
      heldToast,
      allToastsAfterSwitch,
      unsavedAbsentOnDiskBefore,
      diskStillUnsaved,
      notepadTextIntact,
      unsavedTextDeliveredToPrompt,
      movedOnB,
      convBefore,
      convAfter,
      sameConv,
      hostProof
    }
    fs.writeFileSync(path.join(OUT_DIR, `${trialName}.json`), JSON.stringify(res, null, 2), 'utf8')
    log(`[${trialName}] pass=${pass} alive=${agentAliveAfterSwitch}/${editorAliveAfterSwitch} toast=${Boolean(heldToast)} unsaved=${unsavedTextDeliveredToPrompt} movedB=${movedOnB} sameConv=${sameConv}`)
    return res
  } finally {
    try {
      const logFile = path.join(runDir, agent === 'antigravity' ? 'agy-events.jsonl' : `${agent}-events.jsonl`)
      if (fs.existsSync(logFile)) {
        fs.copyFileSync(logFile, path.join(OUT_DIR, `${trialName}-events.jsonl`))
      }
    } catch {}
    await app.stop()
  }
}

async function main() {
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : 'all'
  const smoke = process.argv.includes('--smoke')
  const results = []

  if (only === 'all' || only === 'c') {
    const count = smoke ? 1 : 3
    for (let i = 1; i <= count; i++) {
      try {
        results.push(await runCaseCTrial(i, 'keep'))
      } catch (err) {
        log(`[case-c-keep-${i}] ERROR: ${err.stack || err}`)
        results.push({ trialName: `case-c-keep-${i}`, pass: false, error: String(err) })
      }
    }
    for (let i = 1; i <= count; i++) {
      try {
        results.push(await runCaseCTrial(i, 'restart'))
      } catch (err) {
        log(`[case-c-restart-${i}] ERROR: ${err.stack || err}`)
        results.push({ trialName: `case-c-restart-${i}`, pass: false, error: String(err) })
      }
    }
  }

  if (only === 'all' || only === 'd') {
    const dSpecs = smoke
      ? [
          { agent: 'claude', switchMode: 'manual', editorMode: 'vim' },
          { agent: 'antigravity', switchMode: 'auto', editorMode: 'vim' }
        ]
      : [
          { agent: 'claude', switchMode: 'manual', editorMode: 'vim' },
          { agent: 'codex', switchMode: 'manual', editorMode: 'vim' },
          { agent: 'antigravity', switchMode: 'manual', editorMode: 'vim' },
          { agent: 'claude', switchMode: 'auto', editorMode: 'vim' },
          { agent: 'codex', switchMode: 'auto', editorMode: 'vim' },
          { agent: 'antigravity', switchMode: 'auto', editorMode: 'vim' },
          ...(IS_WIN
            ? [
                { agent: 'claude', switchMode: 'manual', editorMode: 'notepad' },
                { agent: 'codex', switchMode: 'manual', editorMode: 'notepad' },
                { agent: 'antigravity', switchMode: 'manual', editorMode: 'notepad' }
              ]
            : [])
        ]
    for (const s of dSpecs) {
      try {
        results.push(await runCaseDTrial(s))
      } catch (err) {
        const name = `case-d-${s.agent}-${s.switchMode}-${s.editorMode}`
        log(`[${name}] ERROR: ${err.stack || err}`)
        results.push({ trialName: name, ...s, pass: false, error: String(err) })
      }
    }
  }

  const passed = results.filter((r) => r.pass).length
  const summary = {
    suite: `case-cd-${only}`,
    build: BUILD_LABEL,
    os: process.platform,
    passed,
    total: results.length,
    results: results.map((r) => ({ trialName: r.trialName, pass: r.pass, error: r.error || null }))
  }
  fs.writeFileSync(path.join(OUT_DIR, `summary-case-cd-${only}.json`), JSON.stringify(summary, null, 2), 'utf8')
  log(`Case C/D (${only}) finished: ${passed}/${results.length}`)
  process.exit(passed === results.length ? 0 : 1)
}

void main()
