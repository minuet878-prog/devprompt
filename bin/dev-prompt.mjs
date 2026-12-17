#!/usr/bin/env node
import { spawn } from "node:child_process";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import { ConversationBook } from "../src/conversations.mjs";
import { resolveAgentMode } from "../src/dispatcher.mjs";
import { API_HEADER, isLoopbackHostname } from "../src/guard.mjs";
import { runHook } from "../src/hook.mjs";
import { NeedsInput, describeInstall, needsWriting, planInstall, writeInstall } from "../src/install.mjs";
import { buildAgentPrompt } from "../src/prompt-builder.mjs";
import { createProxyServer } from "../src/proxy.mjs";
import { PromptStore, formatMarkdown } from "../src/store.mjs";

function printHelp() {
  console.log(`dev-prompt — 跨框架瀏覽器／手機畫面點選標註與 Agent 自動派送工具

用法：
  dev-prompt init [--start "<指令>"] [--port <埠號>]
  dev-prompt [目標網址] [選項]
  dev-prompt wait [--port 8787]
  dev-prompt prompt [--project <dir>|--out <檔案>]
  dev-prompt list [--project <dir>|--out <檔案>]
  dev-prompt done <id...|all> [--project <dir>|--out <檔案>]
  dev-prompt clear [--project <dir>|--out <檔案>]

常用範例：
  dev-prompt http://127.0.0.1:8000 --project ~/HearWell
  dev-prompt http://127.0.0.1:8000 --project ~/HearWell --agent agy
  dev-prompt http://127.0.0.1:8001 --port 8787 --exec "py313/bin/python manage.py runserver 8001"
  dev-prompt --port 8001 --exec "py313/bin/python manage.py runserver {port}"
  dev-prompt wait --port 8787

選項：
  --target <url>     要代理的目標網站（預設 http://127.0.0.1:8000）
  --port <number>    本機代理埠號（預設 8787）
  --project <dir>    目標專案目錄（預設為目前目錄；Agent 會在此目錄執行修改）
  --out <file>       指定標註 JSON 檔案路徑（預設為專案目錄的 .dev-prompts.json）
  --agent <mode>     派送對象：auto（預設，排隊等開著的對話跑 dev-prompt wait 來拿；在 Antigravity App 裡則開新對話）| antigravity-app | agy | claude | 自訂指令
  --agent-args <s>   額外傳給 agy / claude 的參數（以空白分隔）
  --exec <cmd>       同時啟動並管理開發伺服器（適合整合進 Claude Desktop launch.json）；
                     指令裡寫 {port} 會換成自動挑的空埠號，不用另外指定目標網址
  -h, --help         顯示說明

安裝到專案（init）：先列出要改的內容，同意才寫入
  --start <cmd>      網站的啟動指令，埠號寫成 {port}；認不出專案時才需要
  --port <number>    預覽的埠號；沒給就用專案原本的
  --name <名稱>      launch.json 有好幾個預覽時，指定要加在哪一個
  --dry-run          只列出要改的內容
  --yes              不再詢問，直接寫入

預覽平常只有這台電腦打得開。要用手機看，在工具列按「手機」再用手機掃條碼。`);
}

function parseArgs(argv) {
  const args = {
    command: "serve",
    positionals: [],
    target: null,
    port: null,
    start: null,
    name: null,
    dryRun: false,
    yes: false,
    host: "127.0.0.1",
    out: null,
    project: null,
    agent: "auto",
    agentArgs: [],
    exec: null,
    help: false,
  };

  const raw = [...argv];
  if (raw[0] && ["list", "prompt", "done", "clear", "wait", "hook", "init"].includes(raw[0])) {
    args.command = raw.shift();
  }

  for (let i = 0; i < raw.length; i += 1) {
    const token = raw[i];
    if (token === "-h" || token === "--help") {
      args.help = true;
    } else if (token === "--target") {
      args.target = raw[++i];
    } else if (token === "--port") {
      args.port = Number(raw[++i]);
    } else if (token === "--host") {
      args.host = raw[++i];
    } else if (token === "--out") {
      args.out = raw[++i];
    } else if (token === "--project") {
      args.project = raw[++i];
    } else if (token === "--agent") {
      args.agent = raw[++i];
    } else if (token === "--agent-args") {
      args.agentArgs = String(raw[++i] || "")
        .split(/\s+/)
        .filter(Boolean);
    } else if (token === "--start") {
      args.start = raw[++i];
    } else if (token === "--name") {
      args.name = raw[++i];
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--yes") {
      args.yes = true;
    } else if (token === "--exec") {
      args.exec = raw[++i];
    } else if (!token.startsWith("-")) {
      args.positionals.push(token);
    } else {
      throw new Error(`不認識的選項：${token}`);
    }
  }
  return args;
}

function resolveProjectDir(args) {
  return path.resolve(args.project || process.cwd());
}

function resolveStorePath(args) {
  if (args.out) {
    return path.resolve(args.out);
  }
  return path.join(resolveProjectDir(args), ".dev-prompts.json");
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

// The preview opens as soon as its port answers, so the site has to be up by then.
async function waitUntilReachable(target, timeoutMs = 60000) {
  const { hostname, port, protocol } = new URL(target);
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const up = await new Promise((resolve) => {
      const socket = net.connect({
        host: hostname.replace(/^\[|\]$/g, ""),
        port: Number(port) || (protocol === "https:" ? 443 : 80),
      });
      socket.once("connect", () => resolve(true) || socket.destroy());
      socket.once("error", () => resolve(false));
    });
    if (up) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}

function runWait(port) {
  const req = http.get(`http://127.0.0.1:${port}/__dev-prompt__/wait/`, { headers: { [API_HEADER]: "1" } }, (res) => {
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("end", () => {
      try {
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (payload.prompt) {
          process.stdout.write(payload.prompt);
        }
      } catch {
        process.exit(1);
      }
    });
  });
  req.on("error", (err) => {
    console.error(`連不到本機 dev-prompt（127.0.0.1:${port}）：${err.message}`);
    process.exit(1);
  });
}

async function runInit(args) {
  const dir = resolveProjectDir(args);
  let steps;
  try {
    steps = planInstall(dir, { start: args.start, port: args.port, name: args.name });
  } catch (err) {
    if (!(err instanceof NeedsInput)) {
      throw err;
    }
    console.error(`${err.message}\n還沒寫入任何檔案。`);
    return 1;
  }

  console.log(`專案：${dir}\n\n${describeInstall(steps)}\n`);
  if (!steps.some(needsWriting)) {
    console.log(steps.some((step) => step.paste) ? "其他檔案都不用改。" : "都裝好了，不用再改。");
    return 0;
  }

  let agreed = args.yes && !args.dryRun;
  if (!agreed && !args.dryRun && process.stdin.isTTY && process.stdout.isTTY) {
    const ask = createInterface({ input: process.stdin, output: process.stdout });
    agreed = /^y(es)?$/i.test((await ask.question("要寫入嗎？(y/N) ")).trim());
    ask.close();
  }
  if (!agreed) {
    console.log("還沒寫入任何檔案。同意的話，加上 --yes 再執行一次。");
    return 0;
  }
  writeInstall(dir, steps);
  console.log("寫好了。請開一個新的 Claude 對話，講一句話，再打開預覽。");
  return 0;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  if (args.help) {
    printHelp();
    return;
  }

  if (args.command === "hook") {
    // Anything but a delivered batch must exit 0: other codes would disturb the conversation.
    process.exit(await runHook().catch(() => 0));
  }

  if (args.port !== null && !(Number.isInteger(args.port) && args.port > 0 && args.port <= 65535)) {
    console.error(`埠號不正確：${args.port}`);
    process.exit(1);
  }

  if (args.command === "init") {
    process.exitCode = await runInit(args);
    return;
  }
  args.port ??= 8787;

  if (args.command === "wait") {
    runWait(args.port);
    return;
  }

  const projectDir = resolveProjectDir(args);
  const store = new PromptStore(resolveStorePath(args));

  if (args.command === "list") {
    process.stdout.write(formatMarkdown(store.load()));
    return;
  }

  if (args.command === "prompt") {
    const text = buildAgentPrompt({ items: store.load(), projectDir });
    process.stdout.write(text || "目前沒有待處理的標註。\n");
    return;
  }

  if (args.command === "done") {
    const count = store.markDone(args.positionals.length ? args.positionals : "all");
    console.log(`已將 ${count} 筆標註標記為完成（${store.filePath}）`);
    return;
  }

  if (args.command === "clear") {
    store.clear();
    console.log(`已清空標註清單（${store.filePath}）`);
    return;
  }

  if (!isLoopbackHostname(args.host)) {
    console.error("--host 只能是這台電腦（127.0.0.1）。要用手機看，請在工具列按「手機」。");
    process.exit(1);
  }

  let { exec } = args;
  let target = args.target || args.positionals[0] || "http://127.0.0.1:8000";
  if (exec?.includes("{port}")) {
    const sitePort = await findFreePort();
    exec = exec.replaceAll("{port}", String(sitePort));
    target = `http://127.0.0.1:${sitePort}`;
  }
  try {
    new URL(target);
  } catch {
    console.error(`目標網址格式不正確：${target}（請加上 http:// 或 https://）`);
    process.exit(1);
  }

  // Its own process group, so helpers such as an auto-reloader stop with it.
  const site = exec
    ? spawn(exec, { cwd: projectDir, shell: true, stdio: "inherit", detached: true })
    : null;
  const stopSite = () => {
    try {
      process.kill(-site.pid, "SIGTERM");
    } catch {
      // Not started, or already gone.
    }
  };

  const resolvedAgent = resolveAgentMode(args.agent);
  const server = createProxyServer({
    target,
    store,
    projectDir,
    conversations: new ConversationBook(),
    agent: args.agent,
    agentArgs: args.agentArgs,
  });

  let closing = false;
  const shutdown = (code) => {
    if (closing) {
      return;
    }
    closing = true;
    server.release();
    if (site) {
      stopSite();
    }
    process.exit(code);
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => shutdown(0));
  }
  server.on("error", (err) => {
    console.error(
      err.code === "EADDRINUSE"
        ? `埠號 ${args.port} 已經有別的程式在用，請先關掉它`
        : `無法開啟預覽：${err.message}`
    );
    shutdown(1);
  });
  if (site) {
    site.on("exit", (code) => {
      console.error(`開發伺服器已結束（結束碼 ${code}）`);
      shutdown(code || 0);
    });
    await waitUntilReachable(target);
  }

  server.listen(args.port, args.host, () => {
    console.log("");
    console.log("dev-prompt 預覽已啟動");
    console.log(`  打開：http://127.0.0.1:${args.port}`);
    console.log(`  原網站：${target}`);
    console.log("  手機：在工具列按「手機」，再用手機掃條碼");
    console.log(`  專案目錄：${projectDir}`);
    console.log(`  派送模式：${resolvedAgent}`);
    console.log(`  標註存檔：${store.filePath}`);
    console.log("");
    console.log("按 Ctrl+C 結束。");
  });
}

await main();
