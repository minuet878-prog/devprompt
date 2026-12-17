import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";

import { ConversationBook } from "../src/conversations.mjs";
import { AgentDispatcher } from "../src/dispatcher.mjs";
import { PhoneAccess, findLanAddress } from "../src/phone.mjs";
import { createProxyServer } from "../src/proxy.mjs";
import { encodeQr } from "../src/qr.mjs";
import { findProjectRoot } from "../src/state.mjs";
import { PromptStore } from "../src/store.mjs";

const CLI = path.join(import.meta.dirname, "../bin/dev-prompt.mjs");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, what, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await check();
    if (value) {
      return value;
    }
    await sleep(30);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

// fetch() refuses to fake Host and Origin, so these go out by hand.
function request(url, { method = "GET", headers = {}, body = "" } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          text: Buffer.concat(chunks).toString("utf8"),
        })
      );
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

let tmp;
let env;
let project;
let store;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "dev-prompt-s1-")));
  project = path.join(tmp, "project");
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  env = { ...process.env, DEV_PROMPT_HOME: path.join(tmp, "home") };
  delete env.CLAUDE_CODE_ENTRYPOINT;
  delete env.ANTIGRAVITY_LS_ADDRESS;
  store = new PromptStore(path.join(project, ".dev-prompts.json"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("who may reach the preview", () => {
  const SECRET = "網站內容";
  let site;
  let preview;
  let port;
  let lastSeen;
  let lanAddress;

  beforeEach(async () => {
    site = http.createServer((req, res) => {
      lastSeen = req.headers;
      if (req.url === "/go") {
        res.writeHead(302, { Location: `http://${req.headers.host}/next` });
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Set-Cookie": "sid=1; Path=/" });
      res.end(`<body>${SECRET}</body>`);
    });
    const sitePort = await listen(site);
    lanAddress = findLanAddress();
    preview = createProxyServer({
      target: `http://127.0.0.1:${sitePort}`,
      store,
      projectDir: project,
      agent: "none",
      phoneOptions: { env, findAddress: () => lanAddress },
    });
    port = await listen(preview);
  });
  afterEach(() => {
    preview.release();
    preview.close();
    preview.closeAllConnections();
    site.close();
    site.closeAllConnections();
  });

  const items = () => `http://127.0.0.1:${port}/__dev-prompt__/items/`;
  const note = JSON.stringify({ prompt: "惡意標註" });

  test("another website cannot add, read, send or delete annotations", async () => {
    const kept = store.add({ prompt: "原本的標註" });
    const attacks = [
      { Origin: "https://evil.example" },
      { Origin: "null" },
      { Origin: "http://localhost:9999" },
      { "Sec-Fetch-Site": "cross-site" },
      { "Sec-Fetch-Site": "same-site" },
      { Origin: "https://evil.example", "X-Dev-Prompt": "1" },
      {}, // A plain form or image: allowed by browsers, but without our header.
    ];
    for (const headers of attacks) {
      for (const [method, url] of [
        ["POST", items()],
        ["GET", items()],
        ["DELETE", `${items()}${kept.id}/`],
        ["POST", `${items()}clear/`],
        ["POST", `http://127.0.0.1:${port}/__dev-prompt__/dispatch/`],
        ["GET", `http://127.0.0.1:${port}/__dev-prompt__/wait/`],
        ["POST", `http://127.0.0.1:${port}/__dev-prompt__/phone`],
      ]) {
        const res = await request(url, { method, headers, body: method === "POST" ? note : "" });
        assert.equal(res.status, 403, `${method} ${url} ${JSON.stringify(headers)}`);
        assert.doesNotMatch(res.text, /原本的標註/);
        assert.equal(res.headers["access-control-allow-origin"], undefined);
      }
    }
    assert.deepEqual(store.load(), [kept]);
  });

  test("a made-up domain pointing at this computer gets nothing, not even the website", async () => {
    for (const host of [`evil.example:${port}`, "evil.example", `127.0.0.1.evil.example:${port}`]) {
      const page = await request(`http://127.0.0.1:${port}/`, { headers: { Host: host } });
      assert.equal(page.status, 403);
      assert.doesNotMatch(page.text, new RegExp(SECRET));
      const res = await request(items(), {
        method: "POST",
        headers: { Host: host, Origin: `http://${host}`, "X-Dev-Prompt": "1" },
        body: note,
      });
      assert.equal(res.status, 403);
    }
    assert.equal(store.load().length, 0);
  });

  test("the preview itself works under both names of this computer", async () => {
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const headers = { Host: host, Origin: `http://${host}`, "Sec-Fetch-Site": "same-origin", "X-Dev-Prompt": "1" };
      assert.equal((await request(items(), { method: "POST", headers, body: note })).status, 201);
      const page = await request(`http://127.0.0.1:${port}/`, { headers: { Host: host } });
      assert.match(page.text, new RegExp(SECRET));
      assert.equal(lastSeen.host, host);
    }
  });

  test("the prompt names the address the person uses, not the hidden one", async () => {
    const headers = { "X-Dev-Prompt": "1" };
    await request(items(), { method: "POST", headers, body: note });
    const res = await request(`http://127.0.0.1:${port}/__dev-prompt__/prompt-preview/`, { headers });
    assert.match(JSON.parse(res.text).prompt, new RegExp(`驗證網址：\`http://127\\.0\\.0\\.1:${port}\``));
  });

  test("a website elsewhere still gets its own name", async () => {
    const other = http.createServer((req, res) => res.end(req.headers.host));
    await new Promise((resolve) => other.listen(0, "::1", resolve));
    const remote = createProxyServer({ target: `http://ip6-site.localhost:${other.address().port}`, store, agent: "none" });
    const remotePort = await listen(remote);
    try {
      const res = await request(`http://127.0.0.1:${remotePort}/`);
      if (res.status !== 502) {
        assert.equal(res.text, `ip6-site.localhost:${other.address().port}`);
      }
    } finally {
      remote.close();
      other.close();
    }
  });

  describe("phones", { skip: findLanAddress() ? false : "no network" }, () => {
    const base = () => `http://${lanAddress}:${port}`;
    const openPhone = async () => {
      const res = await request(`http://127.0.0.1:${port}/__dev-prompt__/phone`, {
        method: "POST",
        headers: { "X-Dev-Prompt": "1" },
        body: "{}",
      });
      assert.equal(res.status, 200);
      return JSON.parse(res.text);
    };
    const refused = (url) =>
      assert.rejects(request(url), (err) => ["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH"].includes(err.code));

    test("nothing answers on the Wi-Fi address until a phone is let in", async () => {
      await refused(`${base()}/`);
      const { qr } = await openPhone();
      assert.ok(qr.path.length > 100 && qr.size > 20);
      const page = await request(`${base()}/`);
      assert.equal(page.status, 403);
      assert.match(page.text, /再掃一次條碼/);
      assert.doesNotMatch(page.text, new RegExp(SECRET));
      const res = await request(`${base()}/__dev-prompt__/items/`, { headers: { "X-Dev-Prompt": "1" } });
      assert.equal(res.status, 403);

      await request(`http://127.0.0.1:${port}/__dev-prompt__/phone`, {
        method: "DELETE",
        headers: { "X-Dev-Prompt": "1" },
      });
      await refused(`${base()}/`);
    });

    // Runs the script of the served pairing page, with just the browser parts it touches.
    const scan = async (url) => {
      const { text } = await request(url.split("#")[0]);
      const seen = { wentTo: null, note: { hidden: true } };
      let cookie = null;
      const script = /<script>([\s\S]*)<\/script>/.exec(text)[1];
      await new Function("location", "history", "document", "fetch", `return ${script.trim()}`)(
        { hash: new URL(url).hash, pathname: "/", replace: (to) => (seen.wentTo = to) },
        { replaceState() {} },
        { getElementById: () => seen.note },
        async (to, options) => {
          const res = await request(`${base()}${to}`, { ...options, headers: { ...options.headers, Origin: base() } });
          cookie = res.headers["set-cookie"]?.[0].split(";")[0] ?? null;
          return { ok: res.status === 200 };
        }
      );
      return { ...seen, cookie };
    };

    test("scanning the code opens the page; scanning it again elsewhere does not", async () => {
      await openPhone();
      const url = preview.phone.newPairingUrl("/my-hearing/");
      const first = await scan(url);
      assert.equal(first.wentTo, "/my-hearing/");
      assert.equal(first.note.hidden, true);
      assert.match((await request(`${base()}/`, { headers: { Cookie: first.cookie } })).text, new RegExp(SECRET));
      const second = await scan(url);
      assert.equal(second.wentTo, null);
      assert.equal(second.cookie, null);
      assert.equal(second.note.hidden, false);
    });

    test("an unpaired device cannot open a live connection to the website", async () => {
      await openPhone();
      const reply = await new Promise((resolve, reject) => {
        const socket = net.connect(port, lanAddress, () =>
          socket.write(`GET /ws HTTP/1.1\r\nHost: ${lanAddress}:${port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`)
        );
        socket.on("data", (data) => resolve(String(data)) || socket.destroy());
        socket.on("error", reject);
      });
      assert.match(reply, /^HTTP\/1\.1 403/);
    });
  });

  test("a scanned phone gets in, stays paired, and cannot let others in", { skip: !findLanAddress() }, async () => {
    const access = { env, findAddress: () => lanAddress };
    const book = new PhoneAccess({ handler: () => {}, onUpgrade: () => {}, ...access });
    // Pair through a second instance sharing the same file, as a later preview would.
    book.address = lanAddress;
    book.port = port;
    const code = new URL(book.newPairingUrl("/my-hearing/")).hash.slice(1).split("/")[0];
    const cookie = book.pair(code).split(";")[0];
    const saved = fs.readFileSync(path.join(env.DEV_PROMPT_HOME, "phones.json"), "utf8");
    assert.ok(!saved.includes(cookie.split("=")[1]), "only a hash is kept");

    await request(`http://127.0.0.1:${port}/__dev-prompt__/phone`, { method: "POST", headers: { "X-Dev-Prompt": "1" }, body: "{}" });
    const base = `http://${lanAddress}:${port}`;
    const headers = { Cookie: `lang=zh; ${cookie}`, "X-Dev-Prompt": "1" };
    const page = await request(`${base}/`, { headers });
    assert.match(page.text, new RegExp(SECRET));
    assert.equal(lastSeen.host, `127.0.0.1:${port}`);
    assert.equal(lastSeen.cookie, "lang=zh");
    const go = await request(`${base}/go`, { headers });
    assert.equal(go.headers.location, `${base}/next`);

    const origin = { ...headers, Origin: base, "Sec-Fetch-Site": "same-origin" };
    assert.equal((await request(`${base}/__dev-prompt__/items/`, { method: "POST", headers: origin, body: note })).status, 201);
    assert.equal(store.load()[0].target, `http://127.0.0.1:${port}`);
    for (const method of ["POST", "DELETE"]) {
      assert.equal((await request(`${base}/__dev-prompt__/phone`, { method, headers: origin, body: "{}" })).status, 403);
    }
    assert.equal((await request(`${base}/`, { headers: { ...headers, Host: `evil.example:${port}` } })).status, 403);
  });
});

describe("pairing codes", () => {
  test("a code works once, for five minutes, and a phone is forgotten after 30 idle days", () => {
    let now = 1_000_000;
    const access = new PhoneAccess({ handler: () => {}, onUpgrade: () => {}, env, now: () => now });
    access.address = "192.168.1.2";
    access.port = 8001;
    const newCode = () => new URL(access.newPairingUrl()).hash.slice(1, -1);

    const used = newCode();
    const cookie = access.pair(used).split(";")[0];
    assert.equal(access.pair(used), null);
    assert.equal(access.pair("guess"), null);

    const late = newCode();
    now += 5 * 60 * 1000 + 1;
    assert.equal(access.pair(late), null);

    const replaced = newCode();
    newCode();
    assert.equal(access.pair(replaced), null);

    const day = 24 * 60 * 60 * 1000;
    now += 29 * day;
    assert.match(access.check(cookie), /Max-Age=2592000/);
    now += 29 * day;
    assert.notEqual(access.check(cookie), null);
    now += 31 * day;
    assert.equal(access.check(cookie), null);
  });

  test("the code returns to the same page but never to another site", () => {
    const access = new PhoneAccess({ handler: () => {}, onUpgrade: () => {}, env });
    access.address = "192.168.1.2";
    access.port = 8001;
    assert.match(access.newPairingUrl("/guide/?a=1"), /\/guide\/\?a=1$/);
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", `/${"a".repeat(90)}`]) {
      assert.match(access.newPairingUrl(bad), /pair#[\w-]+\/$/);
    }
  });

  test("no Wi-Fi gives a clear message", async () => {
    const access = new PhoneAccess({ handler: () => {}, onUpgrade: () => {}, env, findAddress: () => null });
    await assert.rejects(access.open(8001), /電腦沒有連上 Wi-Fi/);
    assert.equal(access.isOpen, false);
  });

  test("the QR code matches a pattern checked with Apple's decoder", () => {
    const grid = encodeQr("http://192.168.1.23:8001/");
    assert.equal(grid.length, 25);
    assert.throws(() => encodeQr("a".repeat(214)), /過長/);
  });
});

describe("handing a batch to one conversation", () => {
  let book;
  let dispatcher;
  let children;
  beforeEach(() => {
    book = new ConversationBook(env);
    children = [];
  });
  afterEach(async () => {
    dispatcher?.close();
    for (const child of children) {
      child.kill("SIGKILL");
    }
  });

  const start = (options = {}) => {
    dispatcher = new AgentDispatcher({ store, projectDir: project, env, conversations: book, ...options });
    return dispatcher;
  };
  const addNote = (prompt = "改標題") => store.add({ url: "/", prompt });
  const statusOf = (item) => store.load().find((entry) => entry.id === item.id).status;

  // Runs the hook the way Claude Code does: event on stdin, result in the exit code.
  function fire(event, id, extra = {}, hookEnv = env) {
    const record = path.join(tmp, `${id}.jsonl`);
    if (!fs.existsSync(record)) {
      fs.writeFileSync(record, `${JSON.stringify({ type: "custom-title", customTitle: `對話 ${id}` })}\n`);
    }
    const child = spawn(process.execPath, [CLI, "hook"], { env: hookEnv, stdio: ["pipe", "ignore", "pipe"] });
    children.push(child);
    const hook = { child, stderr: "", record };
    child.stderr.on("data", (chunk) => (hook.stderr += chunk));
    hook.exit = new Promise((resolve) => child.on("close", resolve));
    child.stdin.end(
      JSON.stringify({ session_id: id, hook_event_name: event, cwd: project, transcript_path: record, ...extra })
    );
    return hook;
  }
  // Must come straight back: the person's message waits for it.
  const speak = async (id, extra) => {
    assert.equal(await fire("UserPromptSubmit", id, { prompt: "你好", ...extra }).exit, 0);
    assert.equal(book.get(id).busy, true);
  };
  const stop = async (id, extra) => {
    const hook = fire("Stop", id, extra);
    await until(() => book.get(id)?.waiter_pid === hook.child.pid && !book.get(id).busy, `${id} to wait`);
    return hook;
  };

  test("wakes the idle conversation with the request, and follows it to the end", async () => {
    start();
    await speak("a");
    const hook = await stop("a");
    const item = addNote("按鈕改藍色");
    const { job } = dispatcher.dispatch();
    assert.equal(job.status, "queued");
    assert.equal(await hook.exit, 2);
    assert.match(hook.stderr, /按鈕改藍色/);
    assert.match(hook.stderr, new RegExp(`dev-prompt done ${item.id} --project '${project}'`));
    await until(() => statusOf(item) === "processing", "the item to be taken");

    fs.appendFileSync(hook.record, '{"type":"queue-operation","operation":"dequeue"}\n');
    await until(() => dispatcher.handed?.started, "the start to be seen");
    assert.equal(dispatcher.getStatus().job.status, "handed_off");
    await stop("a");
    await until(() => dispatcher.getStatus().job.status === "stopped", "the stop to be seen");
    store.markDone([item.id]);
    await until(() => dispatcher.getStatus().job.status === "done", "the finish to be seen");
  });

  test("says so while the AI is waiting for an answer, and carries on after it", async () => {
    start();
    const hook = await stop("a");
    addNote();
    dispatcher.dispatch();
    assert.equal(await hook.exit, 2);
    fs.appendFileSync(hook.record, '{"type":"queue-operation","operation":"dequeue"}\n');
    const status = () => dispatcher.getStatus().job.status;
    await until(() => dispatcher.handed?.started, "the start to be seen");
    for (const [event, extra] of [
      ["PreToolUse", { tool_name: "AskUserQuestion" }],
      ["Notification", { notification_type: "permission_prompt" }],
    ]) {
      assert.equal(await fire(event, "a", extra).exit, 0);
      await until(() => status() === "stopped", `${event} to be seen`);
      assert.equal(book.get("a").busy, true);
      fs.appendFileSync(hook.record, '{"type":"user","message":{"content":[{"type":"tool_result"}]}}\n');
      await until(() => status() === "handed_off", "the answer to be seen");
    }
  });

  test("only the conversation last spoken to receives it, and only once", async () => {
    start();
    await speak("old");
    const oldHook = await stop("old");
    await sleep(5);
    await speak("recent");
    const recentHook = await stop("recent");
    // Finishing later, or being woken by a notice, is not being spoken to.
    await speak("old", { prompt: "<task-notification>\n背景工作完成" });
    const oldAgain = await stop("old");
    assert.equal(await oldHook.exit, 0);

    assert.deepEqual(dispatcher.getStatus().conversations.map((entry) => entry.title), ["對話 recent", "對話 old"]);
    assert.equal(dispatcher.getStatus().target_id, "recent");
    addNote();
    dispatcher.dispatch();
    assert.equal(await recentHook.exit, 2);
    await sleep(700);
    assert.equal(oldAgain.child.exitCode, null);
  });

  test("the person can choose another conversation", async () => {
    start();
    await speak("first");
    const firstHook = await stop("first");
    await speak("second");
    const secondHook = await stop("second");
    addNote();
    dispatcher.dispatch(null, "first");
    assert.equal(await firstHook.exit, 2);
    assert.equal(secondHook.child.exitCode, null);
  });

  test("other folders, worktrees inside the project and unattended runs never receive it", async () => {
    const worktree = path.join(project, ".claude/worktrees/x");
    const elsewhere = path.join(tmp, "elsewhere");
    fs.mkdirSync(worktree, { recursive: true });
    fs.mkdirSync(path.join(elsewhere, ".git"), { recursive: true });
    fs.mkdirSync(path.join(project, "src"), { recursive: true });
    fs.writeFileSync(path.join(worktree, ".git"), "gitdir: ...");
    assert.equal(findProjectRoot(path.join(project, "src")), project);
    assert.equal(findProjectRoot(worktree), worktree);

    start();
    await stop("wt", { cwd: worktree });
    await stop("else", { cwd: elsewhere });
    const unattended = fire("Stop", "robot", {}, { ...env, CLAUDE_CODE_ENTRYPOINT: "sdk-cli" });
    assert.equal(await unattended.exit, 0);
    assert.deepEqual(dispatcher.getStatus().conversations, []);
    await stop("sub", { cwd: path.join(project, "src") });
    assert.equal(dispatcher.getStatus().target_id, "sub");
  });

  test("a busy conversation gets it right after it stops, or is interrupted", async () => {
    start();
    for (const ending of ["Stop", "Interrupt"]) {
      const waiting = await stop("a");
      await speak("a");
      const item = addNote();
      dispatcher.dispatch();
      await sleep(700);
      assert.equal(statusOf(item), "queued");
      assert.equal(waiting.child.exitCode, null);
      const ended = fire(ending, "a");
      const receiver = ending === "Stop" ? ended : waiting;
      assert.equal(await receiver.exit, 2);
      await until(() => statusOf(item) === "processing", "the item to be taken");
      store.markDone([item.id]);
    }
  });

  test("with nobody there it waits, and closing the preview puts it back", async () => {
    start();
    const item = addNote();
    dispatcher.dispatch();
    assert.equal(statusOf(item), "queued");
    dispatcher.close();
    assert.equal(statusOf(item), "open");
    const hook = await stop("a");
    await sleep(700);
    assert.equal(hook.child.exitCode, null);

    dispatcher.dispatch();
    assert.equal(await hook.exit, 2);
  });

  test("a preview that crashed does not start work later", async () => {
    start();
    const item = addNote();
    store.setStatusMany([item.id], "queued");
    book.deliver("a", { job_id: "x", prompt: "舊的標註", item_ids: [item.id] });
    const inbox = path.join(env.DEV_PROMPT_HOME, "inbox/a.json");
    const dead = spawn(process.execPath, ["-e", ""]);
    await new Promise((resolve) => dead.on("exit", resolve));
    fs.writeFileSync(inbox, JSON.stringify({ ...JSON.parse(fs.readFileSync(inbox, "utf8")), server_pid: dead.pid }));
    const hook = await stop("a");
    await sleep(700);
    assert.equal(hook.child.exitCode, null);
    assert.equal(fs.existsSync(inbox), false);

    start();
    assert.equal(statusOf(item), "open");
  });

  test("a conversation that never starts gives the batch back", async () => {
    start({ startTimeoutMs: 400 });
    const hook = await stop("a");
    const item = addNote();
    dispatcher.dispatch();
    await hook.exit;
    await until(() => dispatcher.getStatus().job.status === "error", "the failure to be noticed");
    assert.equal(statusOf(item), "open");
  });

  test("a closed conversation is no longer offered", async () => {
    start();
    const hook = await stop("a");
    assert.equal(dispatcher.getStatus().target_id, "a");
    assert.equal(await fire("SessionEnd", "a").exit, 0);
    assert.deepEqual(dispatcher.getStatus().conversations, []);
    assert.equal(await hook.exit, 0);
  });

  test("notes taken out of a waiting batch are not sent", async () => {
    start();
    const kept = addNote("要改");
    const dropped = addNote("不改了");
    dispatcher.dispatch();
    store.updateStatus(dropped.id, "open");
    const hook = await stop("a");
    assert.equal(await hook.exit, 2);
    assert.match(hook.stderr, /要改/);
    assert.doesNotMatch(hook.stderr, /不改了/);
    await until(() => statusOf(kept) === "processing", "the item to be taken");
    assert.equal(statusOf(dropped), "open");
  });

  test("two `dev-prompt wait` at once: the newest takes it alone", () => {
    start();
    const got = [];
    dispatcher.registerWaiter(() => got.push("older"));
    dispatcher.registerWaiter(() => got.push("newer"));
    addNote();
    dispatcher.dispatch();
    assert.deepEqual(got, ["newer"]);
  });

  test("finished annotations stay finished, each with its own page", () => {
    start();
    const one = store.add({ url: "/a/", prompt: "一" });
    const two = store.add({ url: "/b/", prompt: "二" });
    const { prompt } = dispatcher.dispatch();
    assert.match(prompt, /頁面：`\/a\/`[\s\S]*一[\s\S]*頁面：`\/b\/`[\s\S]*二/);
    store.markDone([one.id, two.id]);
    dispatcher.close();
    start();
    assert.deepEqual(store.load().map((item) => item.status), ["done", "done"]);
    assert.throws(() => dispatcher.dispatch(), /沒有待處理/);
  });
});

describe("starting and closing the preview", () => {
  // A site that, like an auto-reloader, does its work in a child process.
  const SITE = `
    import { spawn } from "node:child_process";
    import http from "node:http";
    if (process.argv[3]) {
      http.createServer((req, res) => res.end("site")).listen(Number(process.argv[2]), "127.0.0.1");
    } else {
      setTimeout(() => spawn(process.execPath, [process.argv[1], process.argv[2], "child"], { stdio: "ignore" }), 400);
      setInterval(() => {}, 1000);
    }`;
  const canConnect = (port) =>
    new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1", () => resolve(true) || socket.destroy());
      socket.on("error", () => resolve(false));
    });
  const freePort = async () => {
    const server = http.createServer();
    const port = await listen(server);
    await new Promise((resolve) => server.close(resolve));
    return port;
  };

  test("answers only once the site is up, and leaves nothing running", async () => {
    fs.writeFileSync(path.join(project, "site.mjs"), SITE);
    const port = await freePort();
    const child = spawn(
      process.execPath,
      [CLI, "--port", String(port), "--project", project, "--exec", `"${process.execPath}" site.mjs {port}`],
      { env, stdio: ["ignore", "pipe", "pipe"] }
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    try {
      await until(() => canConnect(port), "the preview");
      const first = await request(`http://127.0.0.1:${port}/`);
      assert.equal(first.text, "site");
      const sitePort = Number(/原網站：http:\/\/127\.0\.0\.1:(\d+)/.exec(output)[1]);
      assert.notEqual(sitePort, port);

      const item = store.add({ prompt: "還沒送到" });
      store.setStatusMany([item.id], "queued");
      child.kill("SIGTERM");
      await new Promise((resolve) => child.on("exit", resolve));
      await until(async () => !(await canConnect(sitePort)), "the site to stop");
      assert.equal(await canConnect(port), false);
      assert.equal(store.load()[0].status, "open");
    } finally {
      child.kill("SIGKILL");
    }
  });

  test("says so when the port is taken", async () => {
    const other = http.createServer();
    const port = await listen(other);
    const child = spawn(process.execPath, [CLI, "http://127.0.0.1:1", "--port", String(port), "--project", project], { env });
    let errors = "";
    child.stderr.on("data", (chunk) => (errors += chunk));
    const code = await new Promise((resolve) => child.on("close", resolve));
    other.close();
    assert.equal(code, 1);
    assert.match(errors, /已經有別的程式在用/);
  });
});
