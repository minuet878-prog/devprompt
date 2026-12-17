import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";

import { buildAgentPrompt } from "./prompt-builder.mjs";
import { isAlive, recordHas, recordSize } from "./state.mjs";

// "conversation" never starts an agent of its own: a send waits for whichever
// conversation runs `dev-prompt wait` (Claude Code, Codex, Antigravity...).
// An installed CLI such as agy runs only when asked for by name.
export function resolveAgentMode(requested = "auto", env = process.env) {
  if (requested === "none") {
    return "conversation";
  }
  if (requested && requested !== "auto") {
    return requested;
  }
  if (env.ANTIGRAVITY_LS_ADDRESS && env.ANTIGRAVITY_CSRF_TOKEN) {
    return "antigravity-app";
  }
  return "conversation";
}

function summarizeOutput(text) {
  const cleaned = String(text || "").trim();
  const lines = cleaned.split(/\r?\n/).filter((line) => line.trim());
  const tail = lines.slice(-6).join("\n");
  return tail.length > 420 ? `${tail.slice(0, 417)}...` : tail;
}

function postJson(urlString, headers, body) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlString);
    const payload = Buffer.from(JSON.stringify(body), "utf8");
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(payload.length),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(text || "{}"));
            } catch {
              resolve({ raw: text });
            }
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${text.slice(0, 200)}`));
          }
        });
      }
    );
    req.on("error", reject);
    req.end(payload);
  });
}

export class AgentDispatcher {
  constructor({
    store,
    projectDir = process.cwd(),
    targetUrl = "",
    agent = "auto",
    agentArgs = [],
    env = process.env,
    conversations = null,
    startTimeoutMs = 30000,
  }) {
    this.store = store;
    this.projectDir = projectDir;
    this.targetUrl = targetUrl;
    this.agent = resolveAgentMode(agent, env);
    this.agentArgs = Array.isArray(agentArgs) ? agentArgs : [];
    this.env = env;
    this.conversations = conversations;
    this.startTimeoutMs = startTimeoutMs;
    this.waiters = new Set();
    // The batch not yet with anyone, and the one a conversation has taken.
    this.pending = null;
    this.handed = null;
    this.timer = null;
    this.currentJob = {
      id: null,
      status: "idle",
      mode: this.agent,
      item_ids: [],
      prompt: "",
      summary: "",
      error: "",
      started_at: null,
      finished_at: null,
    };
    // Left over from a preview that did not close properly; never send those unasked.
    this._releaseQueued();
  }

  getStatus() {
    const open = this._openConversations();
    const target = this._pickTarget(open);
    return {
      job: { ...this.currentJob },
      dispatch_mode: this.agent,
      has_waiter: this.waiters.size > 0,
      conversations: open.map(({ id, title, busy }) => ({ id, title, busy: Boolean(busy) })),
      target_id: target ? target.id : null,
    };
  }

  // Gives back whatever no conversation has taken yet. Call before the preview closes.
  close() {
    clearInterval(this.timer);
    this.timer = null;
    if (this.pending?.delivered_to) {
      this.conversations.withdraw(this.pending.delivered_to);
    }
    this.pending = null;
    this._releaseQueued();
  }

  _releaseQueued() {
    const ids = this.store.load().map((item) => item.id);
    this.store.setStatusMany(ids, "open", ["queued"]);
  }

  _openConversations() {
    return this.conversations ? this.conversations.list(this.projectDir) : [];
  }

  _pickTarget(open, chosen = this.pending?.to) {
    return open.find((entry) => entry.id === chosen) || open[0] || null;
  }

  registerWaiter(resolveFn) {
    if (this.pending && !this.pending.delivered_to) {
      const payload = this._takePending();
      if (payload) {
        this._handOff(resolveFn, payload);
        return () => {};
      }
    }
    this.waiters.add(resolveFn);
    return () => {
      this.waiters.delete(resolveFn);
    };
  }

  _payloadFor(pending) {
    const items = this.store
      .load()
      .filter((item) => pending.item_ids.includes(item.id) && item.status === "queued");
    return {
      job_id: pending.job_id,
      mode: "active-conversation",
      item_ids: items.map((item) => item.id),
      items,
      prompt: this._buildPrompt(items, true),
    };
  }

  // Turns the queued batch into what a conversation receives, or null if every
  // annotation in it was finished, deleted or put back meanwhile.
  _takePending() {
    const payload = this._payloadFor(this.pending);
    this.pending = null;
    if (!payload.items.length) {
      this.currentJob = { ...this.currentJob, status: "idle" };
      return null;
    }
    return payload;
  }

  _handOff(resolveFn, payload) {
    this._markHanded(payload);
    resolveFn(payload);
  }

  _markHanded(payload) {
    this.store.setStatusMany(payload.item_ids, "processing", ["queued"]);
    const now = new Date().toISOString();
    this.currentJob = {
      id: payload.job_id,
      status: "handed_off",
      mode: "active-conversation",
      item_ids: payload.item_ids,
      prompt: payload.prompt,
      summary: "",
      error: "",
      started_at: now,
      finished_at: now,
    };
  }

  // One step of following a batch: pick a conversation, hand over, then see it
  // start and stop. Runs on a timer only while there is something to follow.
  pump(now = Date.now()) {
    if (this.pending) {
      this._pumpPending(now);
    }
    if (this.handed) {
      this._pumpHanded(now);
    }
    if (!this.pending && !this.handed) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  _follow() {
    this.pump();
    if (!this.timer && (this.pending || this.handed)) {
      this.timer = setInterval(() => this.pump(), 300);
      this.timer.unref();
    }
  }

  _pumpPending(now) {
    const open = this._openConversations();
    const { delivered_to: deliveredTo } = this.pending;
    if (deliveredTo) {
      const entry = this.conversations.get(deliveredTo);
      if (entry?.received === this.pending.job_id) {
        this._markTaken(entry.received_at || now);
        return;
      }
      const stillFits = this._pickTarget(open)?.id === deliveredTo && entry && !entry.busy;
      // Failing to withdraw means it was read just now; the next step will see that.
      if (stillFits || !this.conversations.withdraw(deliveredTo)) {
        return;
      }
      this.pending.delivered_to = null;
    }
    const target = this._pickTarget(open);
    if (!target || target.busy) {
      return;
    }
    const payload = this._payloadFor(this.pending);
    if (!payload.items.length) {
      this._takePending();
      return;
    }
    this.pending.payload = payload;
    this.pending.record = target.transcript;
    this.pending.record_size = recordSize(target.transcript);
    this.pending.delivered_to = target.id;
    this.conversations.deliver(target.id, payload);
  }

  // The delivered batch is now in a conversation's hands.
  _markTaken(at) {
    const { payload, delivered_to: to, record, record_size: recordFrom } = this.pending;
    this.pending = null;
    this._markHanded(payload);
    this.handed = {
      job_id: payload.job_id,
      item_ids: payload.item_ids,
      to,
      record,
      record_size: recordFrom,
      at,
      started: false,
    };
  }

  _pumpHanded(now) {
    const job = this.handed;
    const items = this.store.load().filter((item) => job.item_ids.includes(item.id));
    const left = items.filter((item) => item.status === "processing");
    const showStatus = (status) => {
      if (this.currentJob.id === job.job_id) {
        this.currentJob = { ...this.currentJob, status };
      }
    };
    if (!left.length) {
      this.handed = null;
      showStatus(items.some((item) => item.status === "done") ? "done" : "idle");
      return;
    }
    const entry = this.conversations.get(job.to);
    if (!job.started) {
      job.started =
        (entry?.prompted_at || 0) > job.at ||
        (entry?.stopped_at || 0) > job.at ||
        recordHas(job.record, job.record_size, /"operation":"dequeue"|"type":"assistant"/);
      if (!job.started) {
        if (now - job.at > this.startTimeoutMs) {
          this.handed = null;
          this.store.setStatusMany(job.item_ids, "open", ["processing"]);
          showStatus("error");
        }
        return;
      }
    }
    const asking =
      Number.isInteger(entry?.asking_from) &&
      !recordHas(entry.transcript, entry.asking_from, /"type":"tool_result"/);
    const working = entry?.busy && isAlive(entry.owner_pid) && !asking;
    showStatus(working ? "handed_off" : "stopped");
  }

  // Only items still waiting to be sent: processing ones already went to an agent.
  buildPreview(itemIds = null) {
    const all = this.store.load();
    const isOpen = (item) => (item.status || "open") === "open";
    const selected =
      Array.isArray(itemIds) && itemIds.length
        ? all.filter((item) => itemIds.includes(item.id) && isOpen(item))
        : all.filter(isOpen);
    return {
      items: selected,
      prompt: this._buildPrompt(selected),
    };
  }

  _buildPrompt(items, askToMarkDone = false) {
    return buildAgentPrompt({
      items,
      projectDir: this.projectDir,
      targetUrl: this.targetUrl,
      askToMarkDone,
    });
  }

  dispatch(itemIds = null, to = null) {
    if (this.currentJob.status === "running") {
      const err = new Error("Agent 正在處理上一批標註，請稍候完成再送出");
      err.statusCode = 409;
      throw err;
    }

    const { items: picked } = this.buildPreview(itemIds);
    if (!picked.length) {
      const err = new Error("目前沒有待處理的標註可送出");
      err.statusCode = 400;
      throw err;
    }

    const jobId = crypto.randomBytes(4).toString("hex");
    const now = new Date().toISOString();

    if (this.agent === "conversation" || this.waiters.size > 0) {
      // A conversation may be reading the waiting batch this very moment. Settle that
      // first: either it is gone and this is a new batch, or it is ours to add to.
      if (this.pending?.delivered_to) {
        if (this.conversations.withdraw(this.pending.delivered_to)) {
          this.pending.delivered_to = null;
        } else {
          this._markTaken(Date.now());
        }
      }
      const carried = this.pending ? this.pending.item_ids : [];
      const ids = [...new Set([...carried, ...picked.map((item) => item.id)])];
      this.store.setStatusMany(ids, "queued", ["open"]);
      this.pending = { job_id: jobId, item_ids: ids, to, delivered_to: null };
      const { prompt } = this._payloadFor(this.pending);

      if (this.waiters.size > 0 && !to) {
        // Newest first: the last one to ask is the conversation in use.
        const resolveFn = [...this.waiters].at(-1);
        this.waiters.delete(resolveFn);
        this._handOff(resolveFn, this._takePending());
        return { job: { ...this.currentJob }, prompt };
      }

      this.currentJob = {
        id: jobId,
        status: "queued",
        mode: "conversation",
        item_ids: ids,
        prompt,
        summary: "",
        error: "",
        started_at: now,
        finished_at: null,
      };
      this._follow();
      return { job: { ...this.currentJob }, prompt };
    }

    const ids = picked.map((item) => item.id);
    this.store.setStatusMany(ids, "processing", ["open"]);
    const prompt = this._buildPrompt(picked);

    this.currentJob = {
      id: jobId,
      status: "running",
      mode: this.agent,
      item_ids: ids,
      prompt,
      summary: "",
      error: "",
      started_at: now,
      finished_at: null,
    };

    this._runInBackground(jobId, ids, prompt);
    return { job: { ...this.currentJob }, prompt };
  }

  async _runInBackground(jobId, ids, prompt) {
    try {
      let summary = "";
      if (this.agent === "antigravity-app") {
        summary = await this._dispatchToAntigravityApp(ids, prompt);
      } else {
        summary = await this._spawnAgentProcess(prompt);
      }
      const shortNote = summary.split(/\r?\n/)[0].slice(0, 120) || "Agent 已完成修改";
      if (this.agent !== "antigravity-app") {
        for (const id of ids) {
          this.store.updateStatus(id, "done", shortNote);
        }
      }
      if (this.currentJob.id === jobId) {
        this.currentJob = {
          ...this.currentJob,
          status: this.agent === "antigravity-app" ? "handed_off" : "done",
          summary,
          finished_at: new Date().toISOString(),
        };
      }
    } catch (err) {
      // Nothing was handed over, so the items go back to waiting for a send.
      this.store.setStatusMany(ids, "open", ["processing"]);
      if (this.currentJob.id === jobId) {
        this.currentJob = {
          ...this.currentJob,
          status: "error",
          error: err.message || "Agent 執行失敗",
          finished_at: new Date().toISOString(),
        };
      }
    }
  }

  async _dispatchToAntigravityApp(ids, prompt) {
    const address = this.env.ANTIGRAVITY_LS_ADDRESS;
    const token = this.env.ANTIGRAVITY_CSRF_TOKEN;
    if (!address || !token) {
      throw new Error("缺少 ANTIGRAVITY_LS_ADDRESS 或 ANTIGRAVITY_CSRF_TOKEN 環境變數");
    }
    const body = {
      title: `畫面修改標註（${ids.length} 筆）`,
      tags: ["dev-prompt"],
      prompt: [{ text: prompt }],
    };
    if (this.env.ANTIGRAVITY_PROJECT_ID) {
      body.projectId = this.env.ANTIGRAVITY_PROJECT_ID;
    }
    const result = await postJson(
      `http://${address}/product.v1.ConversationService/CreateConversation`,
      {
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": token,
      },
      body
    );
    const convId = result?.conversation?.id || "";
    return convId
      ? `已送到 Antigravity App 新對話（${convId.slice(0, 8)}），Agent 正在處理中！`
      : "已送到 Antigravity App，Agent 正在處理中！";
  }

  _spawnAgentProcess(prompt) {
    return new Promise((resolve, reject) => {
      let command;
      let args;
      let useShell = false;
      let writeToStdin = false;

      if (this.agent === "agy") {
        command = "agy";
        args = ["-p", prompt, "--mode", "accept-edits", ...this.agentArgs];
      } else if (this.agent === "claude") {
        command = "claude";
        args = ["-p", prompt, "--permission-mode", "acceptEdits", ...this.agentArgs];
      } else {
        command = this.agent;
        args = [];
        useShell = true;
        writeToStdin = true;
      }

      const child = spawn(command, args, {
        cwd: this.projectDir,
        env: this.env,
        shell: useShell,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const stdout = [];
      const stderr = [];
      child.stdout.on("data", (chunk) => stdout.push(chunk));
      child.stderr.on("data", (chunk) => stderr.push(chunk));
      child.on("error", (err) => reject(new Error(`無法啟動 ${command}：${err.message}`)));
      child.on("close", (code) => {
        const outText = Buffer.concat(stdout).toString("utf8");
        const errText = Buffer.concat(stderr).toString("utf8");
        if (code === 0 && !outText.trim()) {
          // agy -p exits 0 and prints nothing when a tool call it needs is denied,
          // so a silent run is no proof that anything changed.
          reject(new Error(`${command} 結束了但沒有回報任何結果，標註保持未處理，請到專案確認有沒有改動`));
        } else if (code === 0) {
          resolve(summarizeOutput(outText));
        } else {
          reject(
            new Error(
              `${command} 結束碼 ${code}${errText ? `：${errText.trim().slice(0, 240)}` : ""}`
            )
          );
        }
      });

      if (writeToStdin) {
        child.stdin.write(prompt);
      }
      child.stdin.end();
    });
  }
}
