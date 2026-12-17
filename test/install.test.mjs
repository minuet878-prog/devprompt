import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const BIN = fileURLToPath(new URL("../bin/dev-prompt.mjs", import.meta.url));

function project(files, name = "site") {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "dev-prompt-init-")), name);
  fs.mkdirSync(dir);
  for (const [file, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), typeof body === "string" ? body : JSON.stringify(body, null, 2));
  }
  return dir;
}

function init(dir, ...args) {
  const result = spawnSync(process.execPath, [BIN, "init", "--project", dir, ...args], { encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");
const launchOf = (dir) => JSON.parse(read(dir, ".claude/launch.json")).configurations;
const snapshot = (dir) =>
  fs
    .readdirSync(dir, { recursive: true })
    .map(String)
    .sort()
    .map((file) => [file, fs.statSync(path.join(dir, file)).isFile() ? read(dir, file) : null]);

const VITE = { scripts: { dev: "vite" }, devDependencies: { vite: "^7" } };

test("init lists every change first and writes nothing until told to", () => {
  const dir = project({ "manage.py": "" });
  const before = snapshot(dir);
  for (const args of [[], ["--dry-run"], ["--dry-run", "--yes"]]) {
    const { code, out } = init(dir, ...args);
    assert.equal(code, 0, out);
    for (const file of [".claude/launch.json", ".claude/settings.json", "CLAUDE.md", ".gitignore"]) {
      assert.ok(out.includes(file), `${file} is listed`);
    }
    assert.match(out, /還沒寫入/);
    assert.deepEqual(snapshot(dir), before);
  }
});

test("init recognises Django, Vite and Next.js", () => {
  const cases = [
    [{ "manage.py": "" }, 8000, "python3 manage.py runserver {port}"],
    [{ "manage.py": "", ".venv/bin/python": "" }, 8000, ".venv/bin/python manage.py runserver {port}"],
    [{ "manage.py": "", "py313/bin/python": "" }, 8000, "py313/bin/python manage.py runserver {port}"],
    [{ "package.json": VITE }, 5173, "npm run dev -- --host 127.0.0.1 --port {port} --strictPort"],
    [{ "package.json": VITE, "pnpm-lock.yaml": "" }, 5173, "pnpm run dev --host 127.0.0.1 --port {port} --strictPort"],
    [{ "package.json": { scripts: { dev: "next dev --turbopack" } } }, 3000, "npm run dev -- --hostname 127.0.0.1 --port {port}"],
  ];
  for (const [files, port, start] of cases) {
    const dir = project(files);
    const { code, out } = init(dir, "--yes");
    assert.equal(code, 0, out);
    const [config] = launchOf(dir);
    assert.equal(config.port, port);
    assert.deepEqual(config.runtimeArgs.slice(2), [start, start.replace("{port}", port)]);
  }
});

test("init says what is missing instead of guessing", () => {
  const unclear = [
    {},
    { "package.json": { scripts: { dev: "concurrently 'vite' 'node api.js'" } } },
    { "package.json": { scripts: { start: "node server.js" } } },
    { "manage.py": "", "package.json": VITE },
    { ".claude/launch.json": { configurations: [{ name: "a", runtimeExecutable: "scripts/run.sh", port: 8001 }] } },
    { ".claude/launch.json": { configurations: [{ name: "a", url: "http://localhost:9000", port: 9000 }] } },
    {
      ".claude/launch.json": {
        configurations: [8001, 8002].map((port) => ({ name: `s${port}`, runtimeExecutable: "serve", runtimeArgs: [`${port}`], port })),
      },
    },
  ];
  for (const files of unclear) {
    const dir = project(files);
    const before = snapshot(dir);
    const { code, out } = init(dir, "--yes");
    assert.equal(code, 1, out);
    assert.match(out, /--start|--name/);
    assert.deepEqual(snapshot(dir), before);
  }
  const bad = init(project({}), "--yes", "--start", "python app.py");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /\{port\}/);
});

test("init wraps the preview a project already has and keeps the rest", () => {
  const dir = project({
    ".claude/launch.json": {
      version: "0.0.1",
      configurations: [
        { name: "docs", runtimeExecutable: "mkdocs", runtimeArgs: ["serve"], port: 9000 },
        { name: "web", runtimeExecutable: "my tools/py", runtimeArgs: ["manage.py", "runserver", "127.0.0.1:8001"], port: 8001, env: { DEBUG: "1" } },
      ],
    },
  });
  const { code, out } = init(dir, "--yes", "--name", "web");
  assert.equal(code, 0, out);
  const [docs, web] = launchOf(dir);
  assert.equal(docs.runtimeExecutable, "mkdocs");
  assert.equal(web.port, 8001);
  assert.deepEqual(web.env, { DEBUG: "1" });
  assert.equal(web.runtimeArgs[2], "'my tools/py' manage.py runserver 127.0.0.1:{port}");
  assert.equal(web.runtimeArgs[3], "'my tools/py' manage.py runserver 127.0.0.1:8001");

  const npm = project({
    "package.json": VITE,
    ".claude/launch.json": { configurations: [{ name: "web", runtimeExecutable: "npm", runtimeArgs: ["run", "dev"], port: 4000 }] },
  });
  assert.equal(init(npm, "--yes").code, 0);
  assert.equal(launchOf(npm)[0].port, 4000);
  assert.match(launchOf(npm)[0].runtimeArgs[2], /^npm run dev -- .*--port \{port\}/);
});

test("init keeps existing settings and text, and a second run changes nothing", () => {
  const settings = {
    permissions: { deny: ["Read(./.env)"] },
    hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
  };
  const dir = project({
    "manage.py": "",
    ".claude/settings.json": settings,
    "CLAUDE.md": "# 規則\n\n先提計畫再改。",
    ".gitignore": "*.log",
  });
  assert.equal(init(dir, "--yes").code, 0);

  const written = JSON.parse(read(dir, ".claude/settings.json"));
  assert.deepEqual(written.permissions, settings.permissions);
  assert.deepEqual(written.hooks.Stop[0], settings.hooks.Stop[0]);
  assert.equal(written.hooks.Stop[1].hooks[0].asyncRewake, true);
  // Waiting anywhere else can hold up the person's own message.
  const waiting = Object.entries(written.hooks).filter(([, groups]) =>
    groups.some((group) => group.hooks.some((hook) => hook.asyncRewake))
  );
  assert.deepEqual(waiting.map(([event]) => event), ["Stop"]);
  assert.ok(read(dir, "CLAUDE.md").startsWith("# 規則\n\n先提計畫再改。\n\n<!-- dev-prompt:start -->"));
  assert.equal(read(dir, ".gitignore"), "*.log\n.dev-prompts.json\n");

  const before = snapshot(dir);
  const again = init(dir, "--yes");
  assert.equal(again.code, 0);
  assert.match(again.out, /都裝好了/);
  assert.deepEqual(snapshot(dir), before);
});

test("init updates only its own part of CLAUDE.md", () => {
  const dir = project({
    "manage.py": "",
    "CLAUDE.md": "前面\n<!-- dev-prompt:start -->\n舊的\n<!-- dev-prompt:end -->\n後面\n",
  });
  assert.equal(init(dir, "--yes").code, 0);
  const text = read(dir, "CLAUDE.md");
  assert.ok(text.startsWith("前面\n<!-- dev-prompt:start -->\n"));
  assert.ok(text.endsWith("<!-- dev-prompt:end -->\n後面\n"));
  assert.ok(!text.includes("舊的"));
});

test("init leaves files it cannot safely rewrite and shows what to paste", () => {
  const files = {
    "manage.py": "",
    ".claude/launch.json": '{\n  // 我的註解\n  "configurations": []\n}',
    ".claude/settings.json": '{ "hooks": ',
    "CLAUDE.md": "<!-- dev-prompt:start -->\n沒有結尾",
  };
  const dir = project(files);
  const { code, out } = init(dir, "--yes");
  assert.equal(code, 0, out);
  for (const file of [".claude/launch.json", ".claude/settings.json", "CLAUDE.md"]) {
    assert.equal(read(dir, file), files[file]);
  }
  assert.match(out, /自己貼/);
  assert.match(out, /"runtimeExecutable": "sh"/);
  assert.match(out, /"asyncRewake": true/);
  assert.equal(read(dir, ".gitignore"), ".dev-prompts.json\n");
});

test("the written preview command runs with and without dev-prompt, also in folders with spaces", () => {
  const dir = project({ "my app.sh": 'echo "site on $1"' }, "聽力 工具");
  const { code, out } = init(dir, "--yes", "--port", "8123", "--start", "sh 'my app.sh' {port}");
  assert.equal(code, 0, out);
  const [config] = launchOf(dir);
  const run = (PATH) =>
    execFileSync("/bin/sh", config.runtimeArgs, { cwd: dir, encoding: "utf8", env: { PATH } });
  assert.equal(run("/usr/bin:/bin"), "site on 8123\n");

  const tools = fs.mkdtempSync(path.join(os.tmpdir(), "dev-prompt-bin-"));
  fs.writeFileSync(path.join(tools, "dev-prompt"), '#!/bin/sh\nfor a in "$@"; do echo "[$a]"; done\n', { mode: 0o755 });
  assert.equal(run(`${tools}:/usr/bin:/bin`), "[--port]\n[8123]\n[--exec]\n[sh 'my app.sh' {port}]\n");
});
