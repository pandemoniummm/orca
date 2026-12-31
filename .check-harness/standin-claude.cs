using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

class StandinClaude {
  static string logPath;
  static string claudeDir;
  static string homeDir;
  static string runDir;
  static string account = "unknown";
  static string email = "";
  static string conversationId;
  static bool resumed = false;
  static string cwd;
  static string transcriptPath;
  static string modelName = "claude-sonnet-4-6";
  static string pluginDir = "";
  static int myPid;
  static int stopDelayMs = 0;
  static volatile bool exiting = false;
  static volatile Process activeEditor = null;
  static readonly object logLock = new object();

  static string JsonEsc(string s) {
    if (s == null) return "null";
    var sb = new StringBuilder("\"");
    foreach (char c in s) {
      if (c == '\\') sb.Append("\\\\");
      else if (c == '"') sb.Append("\\\"");
      else if (c == '\n') sb.Append("\\n");
      else if (c == '\r') sb.Append("\\r");
      else if (c == '\t') sb.Append("\\t");
      else if (c < 32) sb.AppendFormat("\\u{0:x4}", (int)c);
      else sb.Append(c);
    }
    sb.Append("\"");
    return sb.ToString();
  }

  static void LogEvent(string ev, string extraJson) {
    try {
      lock (logLock) {
        Directory.CreateDirectory(Path.GetDirectoryName(logPath));
        long ts = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
        string paneKey = Environment.GetEnvironmentVariable("ORCA_PANE_KEY");
        string customFlag = Environment.GetEnvironmentVariable("CUSTOM_AGENT_FLAG");
        string ownLogin = Environment.GetEnvironmentVariable("ORCA_CUSTOM_CLAUDE_OWN_LOGIN");
        string line = "{"
          + "\"t\":" + ts
          + ",\"pid\":" + myPid
          + ",\"account\":" + JsonEsc(account)
          + ",\"email\":" + (string.IsNullOrEmpty(email) ? "null" : JsonEsc(email))
          + ",\"configDir\":" + JsonEsc(claudeDir)
          + ",\"customFlag\":" + (string.IsNullOrEmpty(customFlag) ? "null" : JsonEsc(customFlag))
          + ",\"ownLoginEnv\":" + (string.IsNullOrEmpty(ownLogin) ? "null" : JsonEsc(ownLogin))
          + ",\"paneKey\":" + (string.IsNullOrEmpty(paneKey) ? "null" : JsonEsc(paneKey))
          + ",\"event\":" + JsonEsc(ev)
          + (string.IsNullOrEmpty(extraJson) ? "" : "," + extraJson)
          + "}\n";
        File.AppendAllText(logPath, line, new UTF8Encoding(false));
      }
    } catch {}
  }

  static string GetOpt(string[] args, params string[] names) {
    for (int i = 0; i < args.Length; i++) {
      foreach (string n in names) {
        if (args[i] == n && i + 1 < args.Length) return args[i + 1];
        if (args[i].StartsWith(n + "=")) return args[i].Substring(n.Length + 1);
      }
    }
    return null;
  }

  static void DetectAccount() {
    string[] cands = new string[] {
      Path.Combine(claudeDir, ".claude.json"),
      Path.Combine(homeDir, ".claude.json")
    };
    foreach (string c in cands) {
      try {
        if (!File.Exists(c)) continue;
        string txt = File.ReadAllText(c, Encoding.UTF8);
        var m = Regex.Match(txt, "\"emailAddress\"\\s*:\\s*\"([^\"]+)\"");
        if (m.Success) { email = m.Groups[1].Value; break; }
      } catch {}
    }
    string low = claudeDir.ToLowerInvariant();
    if (low.Contains("custom-claude")) account = "Custom";
    else if (email.StartsWith("claude-a@") || low.Contains("claude-acct-a")) account = "A";
    else if (email.StartsWith("claude-b@") || low.Contains("claude-acct-b")) account = "B";
    else if (email.StartsWith("claude-c@") || low.Contains("claude-acct-c")) account = "C";
    else if (email.StartsWith("claude-z@") || low.Contains("claude-acct-z")) account = "Z";
    else if (email.StartsWith("claude-sys@")) account = "System";
  }

  static void AppendTranscript(string role, string text) {
    try {
      string line = "{\"type\":" + JsonEsc(role)
        + ",\"sessionId\":" + JsonEsc(conversationId)
        + ",\"message\":{\"role\":" + JsonEsc(role) + ",\"content\":" + JsonEsc(text) + "}"
        + ",\"timestamp\":" + JsonEsc(DateTime.UtcNow.ToString("o")) + "}\n";
      File.AppendAllText(transcriptPath, line, new UTF8Encoding(false));
    } catch {}
  }

  static bool PostDirectHook(string eventName, string payloadJson) {
    try {
      string port = Environment.GetEnvironmentVariable("ORCA_AGENT_HOOK_PORT") ?? "";
      string token = Environment.GetEnvironmentVariable("ORCA_AGENT_HOOK_TOKEN") ?? "";
      string ep = Environment.GetEnvironmentVariable("ORCA_AGENT_HOOK_ENDPOINT");
      if (!string.IsNullOrEmpty(ep) && File.Exists(ep)) {
        foreach (string line in File.ReadAllLines(ep)) {
          var m = Regex.Match(line.Trim(), "^(?:export\\s+|set\\s+)?(ORCA_AGENT_HOOK_PORT|ORCA_AGENT_HOOK_TOKEN)=['\"]?([^'\"\\r\\n]+)");
          if (m.Success) {
            if (m.Groups[1].Value == "ORCA_AGENT_HOOK_PORT") port = m.Groups[2].Value;
            if (m.Groups[1].Value == "ORCA_AGENT_HOOK_TOKEN") token = m.Groups[2].Value;
          }
        }
      }
      string paneKey = Environment.GetEnvironmentVariable("ORCA_PANE_KEY");
      if (string.IsNullOrEmpty(port) || string.IsNullOrEmpty(token) || string.IsNullOrEmpty(paneKey)) return false;
      string tabId = Environment.GetEnvironmentVariable("ORCA_TAB_ID");
      string wtId = Environment.GetEnvironmentVariable("ORCA_WORKTREE_ID");
      string launchTok = Environment.GetEnvironmentVariable("ORCA_AGENT_LAUNCH_TOKEN");
      string envName = Environment.GetEnvironmentVariable("ORCA_AGENT_HOOK_ENV") ?? "production";
      var sb = new StringBuilder("{");
      sb.Append("\"paneKey\":").Append(JsonEsc(paneKey));
      if (!string.IsNullOrEmpty(tabId)) sb.Append(",\"tabId\":").Append(JsonEsc(tabId));
      if (!string.IsNullOrEmpty(wtId)) sb.Append(",\"worktreeId\":").Append(JsonEsc(wtId));
      if (!string.IsNullOrEmpty(launchTok)) sb.Append(",\"launchToken\":").Append(JsonEsc(launchTok));
      sb.Append(",\"hookEventName\":").Append(JsonEsc(eventName));
      sb.Append(",\"env\":").Append(JsonEsc(envName));
      sb.Append(",\"payload\":").Append(payloadJson);
      sb.Append("}");
      byte[] bytes = new UTF8Encoding(false).GetBytes(sb.ToString());
      string hookPath = Environment.GetEnvironmentVariable("ORCA_CUSTOM_HOOK_PATH");
      if (string.IsNullOrEmpty(hookPath)) hookPath = "/hook/claude";
      var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + hookPath);
      req.Method = "POST";
      req.ContentType = "application/json";
      req.Headers["X-Orca-Agent-Hook-Token"] = token;
      req.KeepAlive = false;
      req.Timeout = 4000;
      req.Proxy = null;
      req.ContentLength = bytes.Length;
      using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);
      using (var resp = (HttpWebResponse)req.GetResponse()) {
        return (int)resp.StatusCode >= 200 && (int)resp.StatusCode < 300;
      }
    } catch {
      return false;
    }
  }

  static bool RunHookExeDirect(string cmdStr, string payloadJson) {
    try {
      string trimmed = cmdStr.Trim();
      string exePath = "";
      string exeArgs = "";
      if (trimmed.StartsWith("\"")) {
        int end = trimmed.IndexOf('"', 1);
        if (end < 0) return false;
        exePath = trimmed.Substring(1, end - 1).Replace('/', '\\');
        exeArgs = trimmed.Substring(end + 1).Trim();
      } else {
        int sp = trimmed.IndexOf(' ');
        if (sp < 0) {
          exePath = trimmed.Replace('/', '\\');
        } else {
          exePath = trimmed.Substring(0, sp).Replace('/', '\\');
          exeArgs = trimmed.Substring(sp + 1).Trim();
        }
      }
      if (!File.Exists(exePath)) return false;
      var psi = new ProcessStartInfo();
      psi.FileName = exePath;
      psi.Arguments = exeArgs;
      psi.UseShellExecute = false;
      psi.RedirectStandardInput = true;
      psi.RedirectStandardOutput = true;
      psi.RedirectStandardError = true;
      psi.CreateNoWindow = true;
      psi.EnvironmentVariables["ORCA_HOOK_AGENT_PID"] = myPid.ToString();
      using (var p = Process.Start(psi)) {
        using (var sw = new StreamWriter(p.StandardInput.BaseStream, new UTF8Encoding(false))) {
          sw.Write(payloadJson);
        }
        p.WaitForExit(6000);
        return p.ExitCode == 0;
      }
    } catch {
      return false;
    }
  }

  static void InvokeHook(string eventName, string extraFieldsJson) {
    string payloadJson = "{"
      + "\"hook_event_name\":" + JsonEsc(eventName)
      + ",\"session_id\":" + JsonEsc(conversationId)
      + ",\"transcript_path\":" + JsonEsc(transcriptPath)
      + ",\"cwd\":" + JsonEsc(cwd)
      + ",\"model\":" + JsonEsc(modelName)
      + (string.IsNullOrEmpty(extraFieldsJson) ? "" : "," + extraFieldsJson)
      + "}";

    var cands = new List<KeyValuePair<string, string>>();
    var pDirs = new List<string>();
    if (!string.IsNullOrEmpty(pluginDir)) pDirs.Add(pluginDir);
    string envPluginDirs = Environment.GetEnvironmentVariable("CLAUDE_CODE_PLUGIN_DIRS") ?? "";
    foreach (string d in envPluginDirs.Split(new[] { Path.PathSeparator }, StringSplitOptions.RemoveEmptyEntries)) {
      if (!pDirs.Contains(d)) pDirs.Add(d);
    }
    string envHookPlugin = Environment.GetEnvironmentVariable("ORCA_CLAUDE_HOOK_PLUGIN_DIR") ?? "";
    if (!string.IsNullOrEmpty(envHookPlugin) && !pDirs.Contains(envHookPlugin)) pDirs.Add(envHookPlugin);
    foreach (string d in pDirs) {
      cands.Add(new KeyValuePair<string, string>(Path.Combine(d, "hooks", "hooks.json"), d));
    }
    string defaultRoot = pDirs.Count > 0 ? pDirs[0] : "";
    cands.Add(new KeyValuePair<string, string>(Path.Combine(claudeDir, "settings.json"), defaultRoot));
    cands.Add(new KeyValuePair<string, string>(Path.Combine(homeDir, ".claude", "settings.json"), defaultRoot));

    int ranCount = 0;
    string sourceUsed = "none";
    foreach (var cand in cands) {
      string cfg = cand.Key;
      string pRoot = cand.Value;
      if (!File.Exists(cfg)) continue;
      try {
        string txt = File.ReadAllText(cfg, Encoding.UTF8);
        int idx = txt.IndexOf("\"" + eventName + "\"");
        if (idx < 0 && eventName == "StopFailure") idx = txt.IndexOf("\"Stop\"");
        if (idx < 0) continue;
        string sub = txt.Substring(idx, Math.Min(2500, txt.Length - idx));
        var m = Regex.Match(sub, "\"command\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)+)\"");
        if (!m.Success) continue;
        string cmdStr = Regex.Unescape(m.Groups[1].Value);
        if (!string.IsNullOrEmpty(pRoot)) cmdStr = cmdStr.Replace("${CLAUDE_PLUGIN_ROOT}", pRoot);
        if (RunHookExeDirect(cmdStr, payloadJson)) {
          ranCount++;
          sourceUsed = Path.GetFileName(cfg);
          break;
        }
      } catch {}
    }

    if (ranCount == 0) {
      if (PostDirectHook(eventName, payloadJson)) {
        ranCount = 1;
        sourceUsed = "direct-http";
      }
    }
    LogEvent("hook", "\"eventName\":" + JsonEsc(eventName) + ",\"conversationId\":" + JsonEsc(conversationId) + ",\"ranCount\":" + ranCount + ",\"source\":" + JsonEsc(sourceUsed));
  }

  static void DrawPrompt() {
    Console.Write("\nClaude stand-in (Account " + account + ", " + conversationId + ")\n> ");
    Console.Out.Flush();
  }

  static void GracefulExit(string reason) {
    if (exiting) return;
    exiting = true;
    LogEvent("stopping", "\"conversationId\":" + JsonEsc(conversationId) + ",\"reason\":" + JsonEsc(reason) + ",\"stopDelayMs\":" + stopDelayMs);
    if (stopDelayMs > 0) Thread.Sleep(stopDelayMs);
    LogEvent("stopped", "\"conversationId\":" + JsonEsc(conversationId) + ",\"reason\":" + JsonEsc(reason));
    Environment.Exit(0);
  }

  static void OpenEditor(string mode) {
    string tmpBase = Path.Combine(runDir, "tmp", "claude");
    Directory.CreateDirectory(tmpBase);
    string promptFile = Path.Combine(tmpBase, "claude-prompt-" + Guid.NewGuid().ToString() + ".md");
    File.WriteAllText(promptFile, "", new UTF8Encoding(false));
    string editorBin = mode == "notepad" ? @"C:\Windows\System32\notepad.exe" : "vim.exe";
    var psi = new ProcessStartInfo();
    psi.FileName = editorBin;
    psi.Arguments = "\"" + promptFile + "\"";
    psi.UseShellExecute = false;
    var child = Process.Start(psi);
    activeEditor = child;
    LogEvent("editor_opened", "\"conversationId\":" + JsonEsc(conversationId) + ",\"editor\":" + JsonEsc(editorBin) + ",\"editorPid\":" + child.Id + ",\"promptFile\":" + JsonEsc(promptFile));
    string fireFile = Path.Combine(runDir, "fire-limit");
    while (!child.HasExited) {
      if (File.Exists(fireFile)) {
        try { File.Delete(fireFile); } catch {}
        string msg = "You've hit your limit · resets 8pm (UTC)";
        LogEvent("editor_open_limit_fired", "\"conversationId\":" + JsonEsc(conversationId));
        InvokeHook("UserPromptSubmit", "\"prompt\":\"HIT_LIMIT_EDITOR_OPEN\"");
        Thread.Sleep(80);
        InvokeHook("StopFailure", "\"error\":\"rate_limit\",\"error_details\":" + JsonEsc(msg) + ",\"last_assistant_message\":" + JsonEsc(msg));
      }
      Thread.Sleep(150);
    }
    activeEditor = null;
    string saved = "";
    try { saved = File.ReadAllText(promptFile, Encoding.UTF8).Trim(); } catch {}
    LogEvent("editor_closed", "\"conversationId\":" + JsonEsc(conversationId) + ",\"editorPid\":" + child.Id + ",\"promptFile\":" + JsonEsc(promptFile) + ",\"text\":" + JsonEsc(saved));
    if (!string.IsNullOrEmpty(saved)) HandlePrompt(saved);
    else DrawPrompt();
  }

  static void HandlePrompt(string raw) {
    string text = Regex.Replace(raw ?? "", "\x1b\\[200~|\x1b\\[201~|\x1b\\[[0-9;?]*[ -/]*[@-~]|\\r", "").Trim();
    if (string.IsNullOrEmpty(text)) return;
    if (text == "/exit" || text == "/quit") {
      GracefulExit("exit_cmd");
      return;
    }
    var edMatch = Regex.Match(text, "^OPEN_EDITOR(?::([A-Za-z0-9._-]+))?");
    if (edMatch.Success) {
      string mode = edMatch.Groups[1].Success ? edMatch.Groups[1].Value : "vim";
      OpenEditor(mode);
      return;
    }
    if (text.Contains("HIT_LIMIT")) {
      AppendTranscript("user", text);
      LogEvent("prompt_limit", "\"conversationId\":" + JsonEsc(conversationId) + ",\"text\":" + JsonEsc(text));
      InvokeHook("UserPromptSubmit", "\"prompt\":" + JsonEsc(text));
      Thread.Sleep(100);
      string msg = "You've hit your limit · resets 8pm (UTC)";
      Console.WriteLine("\n" + msg);
      InvokeHook("StopFailure", "\"error\":\"rate_limit\",\"error_details\":" + JsonEsc(msg));
      DrawPrompt();
      return;
    }
    if (text.Contains("HOLD_BUSY")) {
      AppendTranscript("user", text);
      LogEvent("held_busy", "\"conversationId\":" + JsonEsc(conversationId));
      InvokeHook("UserPromptSubmit", "\"prompt\":" + JsonEsc(text));
      Console.WriteLine("\nWorking on Account " + account + " (holding busy)...");
      return;
    }
    AppendTranscript("user", text);
    LogEvent("prompt", "\"conversationId\":" + JsonEsc(conversationId) + ",\"resumed\":" + (resumed ? "true" : "false") + ",\"text\":" + JsonEsc(text));
    InvokeHook("UserPromptSubmit", "\"prompt\":" + JsonEsc(text));
    Thread.Sleep(120);
    string reply = "Claude reply on Account " + account + " (" + conversationId + ")";
    AppendTranscript("assistant", reply);
    Console.WriteLine("\n" + reply);
    InvokeHook("Stop", "\"last_assistant_message\":" + JsonEsc(reply));
    DrawPrompt();
  }

  static void RunChatMode(string[] args) {
    LogEvent("chat_start", "\"conversationId\":" + JsonEsc(conversationId) + ",\"resumed\":" + (resumed ? "true" : "false"));
    Console.WriteLine("{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":" + JsonEsc(conversationId)
      + ",\"cwd\":" + JsonEsc(cwd)
      + ",\"model\":" + JsonEsc(modelName)
      + ",\"tools\":[],\"permissionMode\":\"default\",\"claude_code_version\":\"2.1.354\"}");
    Console.Out.Flush();
    string line;
    while ((line = Console.ReadLine()) != null) {
      if (string.IsNullOrWhiteSpace(line)) continue;
      if (line.Contains("\"control_request\"")) {
        var reqIdM = Regex.Match(line, "\"request_id\"\\s*:\\s*\"([^\"]+)\"");
        string reqId = reqIdM.Success ? reqIdM.Groups[1].Value : "req-1";
        string respInner = line.Contains("\"initialize\"")
          ? "{\"commands\":[],\"output_style\":\"default\",\"available_output_styles\":[\"default\"],\"models\":[{\"value\":\"claude-sonnet-4-6\",\"displayName\":\"Claude Sonnet 4.6\"}]}"
          : "{}";
        Console.WriteLine("{\"type\":\"control_response\",\"response\":{\"subtype\":\"success\",\"request_id\":" + JsonEsc(reqId) + ",\"response\":" + respInner + "}}");
        Console.Out.Flush();
        continue;
      }
      if (line.Contains("\"type\":\"user\"") || line.Contains("\"type\": \"user\"")) {
        string reply = "Claude chat reply on Account " + account + " (" + conversationId + ")";
        LogEvent("chat_turn", "\"conversationId\":" + JsonEsc(conversationId));
        Console.WriteLine("{\"type\":\"assistant\",\"uuid\":" + JsonEsc(Guid.NewGuid().ToString())
          + ",\"session_id\":" + JsonEsc(conversationId)
          + ",\"message\":{\"id\":\"msg_1\",\"role\":\"assistant\",\"model\":\"claude-sonnet-4-6\",\"content\":[{\"type\":\"text\",\"text\":" + JsonEsc(reply) + "}]}}");
        Console.WriteLine("{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"session_id\":" + JsonEsc(conversationId)
          + ",\"result\":" + JsonEsc(reply) + ",\"duration_ms\":25,\"num_turns\":1}");
        Console.Out.Flush();
      }
    }
  }

  static int Main(string[] args) {
    foreach (string a in args) {
      if (a == "--version" || a == "-v" || a == "-V") {
        Console.WriteLine("2.1.354 (Claude Code)");
        return 0;
      }
      if (a == "--help" || a == "-h") {
        Console.WriteLine("Usage: claude [options] [prompt]\n  --dangerously-skip-permissions\n  --resume <id>");
        return 0;
      }
    }

    myPid = Process.GetCurrentProcess().Id;
    homeDir = Environment.GetEnvironmentVariable("USERPROFILE") ?? Environment.GetEnvironmentVariable("HOME") ?? "";
    claudeDir = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
    if (string.IsNullOrEmpty(claudeDir)) claudeDir = Path.Combine(homeDir, ".claude");
    runDir = Environment.GetEnvironmentVariable("CHECK_AGY_RUN_DIR") ?? Path.GetTempPath();
    logPath = Environment.GetEnvironmentVariable("CHECK_CLAUDE_LOG") ?? Path.Combine(runDir, "claude-events.jsonl");
    int.TryParse(Environment.GetEnvironmentVariable("CHECK_CLAUDE_STOP_DELAY_MS") ?? "0", out stopDelayMs);

    DetectAccount();
    cwd = Directory.GetCurrentDirectory();
    string res = GetOpt(args, "--resume", "-r");
    string explicitSid = GetOpt(args, "--session-id");
    resumed = !string.IsNullOrEmpty(res);
    conversationId = resumed ? res : (!string.IsNullOrEmpty(explicitSid) ? explicitSid : Guid.NewGuid().ToString());
    string mOpt = GetOpt(args, "--model");
    if (!string.IsNullOrEmpty(mOpt)) modelName = mOpt;
    pluginDir = GetOpt(args, "--plugin-dir") ?? "";

    string outFmt = GetOpt(args, "--output-format");
    string inFmt = GetOpt(args, "--input-format");
    if (outFmt == "stream-json" || inFmt == "stream-json") {
      RunChatMode(args);
      return 0;
    }

    string slug = Regex.Replace(cwd, "[^a-zA-Z0-9]", "-");
    string projDir = Path.Combine(claudeDir, "projects", slug);
    Directory.CreateDirectory(projDir);
    transcriptPath = Path.Combine(projDir, conversationId + ".jsonl");

    Console.CancelKeyPress += (s, e) => {
      e.Cancel = true;
      GracefulExit("sigint");
    };

    var sbArgs = new StringBuilder("[");
    for (int i = 0; i < args.Length; i++) {
      if (i > 0) sbArgs.Append(",");
      sbArgs.Append(JsonEsc(args[i]));
    }
    sbArgs.Append("]");
    LogEvent("start", "\"argv\":" + sbArgs.ToString() + ",\"conversationId\":" + JsonEsc(conversationId) + ",\"resumed\":" + (resumed ? "true" : "false") + ",\"model\":" + JsonEsc(modelName));
    AppendTranscript("system", "started account=" + account);
    InvokeHook("SessionStart", "\"source\":" + JsonEsc(resumed ? "resume" : "startup"));
    InvokeHook("Stop", "");
    DrawPrompt();

    string initialPrompt = null;
    var valFlags = new HashSet<string>(new string[] {
      "--resume", "-r", "--model", "--permission-mode", "--append-system-prompt",
      "--settings", "--plugin-dir", "--add-dir", "--effort", "--prefill"
    });
    for (int i = 0; i < args.Length; i++) {
      string a = args[i];
      if (a == "--") {
        if (i + 1 < args.Length) {
          var rest = new List<string>();
          for (int j = i + 1; j < args.Length; j++) rest.Add(args[j]);
          initialPrompt = string.Join(" ", rest.ToArray());
        }
        break;
      }
      if (valFlags.Contains(a)) { i++; continue; }
      if (a.StartsWith("-")) continue;
      initialPrompt = a;
      break;
    }

    if (!string.IsNullOrEmpty(initialPrompt)) {
      ThreadPool.QueueUserWorkItem((_) => {
        Thread.Sleep(250);
        HandlePrompt(initialPrompt);
      });
    }

    string line;
    while ((line = Console.ReadLine()) != null) {
      if (activeEditor != null) continue;
      if (!string.IsNullOrWhiteSpace(line)) HandlePrompt(line);
    }
    GracefulExit("stdin_close");
    return 0;
  }
}
