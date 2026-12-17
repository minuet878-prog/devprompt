import fs from "node:fs";

import { ConversationBook } from "./conversations.mjs";
import { findProjectRoot, recordSize } from "./state.mjs";

const POLL_MS = 300;
const TITLE_SCAN_BYTES = 512 * 1024;

function tail(file, bytes) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    return buffer.toString("utf8");
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

// The name shown in the sidebar, kept by Claude Code in the conversation record.
export function readTitle(transcriptPath) {
  const lines = tail(transcriptPath, TITLE_SCAN_BYTES).split("\n").reverse();
  for (const line of lines) {
    if (line.includes('"custom-title"')) {
      try {
        const entry = JSON.parse(line);
        if (entry.type === "custom-title" && entry.customTitle) {
          return String(entry.customTitle).slice(0, 60);
        }
      } catch {
        // A line cut off by the tail read.
      }
    }
  }
  return "";
}

// Notices the app sends by itself also arrive as prompts; they are not the person talking.
const isFromPerson = (prompt) => !/^\s*<(task-notification|system-reminder)\b/.test(prompt || "");

export function recordEvent(book, input, { ownerPid = process.ppid, now = Date.now() } = {}) {
  const id = input.session_id;
  const known = book.get(id) || {};
  // Claude has put a question or a permission request to the person and stays mid-turn.
  // The answer shows up in the conversation record after this point.
  if (input.hook_event_name === "PreToolUse" || input.hook_event_name === "Notification") {
    return book.update(id, { asking_from: recordSize(input.transcript_path) });
  }
  const changes = {
    owner_pid: ownerPid,
    root: findProjectRoot(input.cwd || process.cwd()),
    transcript: input.transcript_path || known.transcript || "",
    title: readTitle(input.transcript_path) || known.title || "",
    asking_from: null,
  };
  if (input.hook_event_name === "UserPromptSubmit") {
    changes.busy = true;
    changes.prompted_at = now;
    if (isFromPerson(input.prompt)) {
      changes.spoke_at = now;
      changes.title ||= String(input.prompt || "").trim().split("\n")[0].slice(0, 60);
    }
  } else {
    changes.busy = false;
    changes.stopped_at = now;
    changes.spoke_at = known.spoke_at || now;
  }
  return book.update(id, changes);
}

// Waits until a batch arrives, then resolves with its text. Resolves with null when a
// newer hook of the same conversation took over or the conversation itself is gone.
export function waitForBatch(book, id, { ownerPid = process.ppid, pollMs = POLL_MS } = {}) {
  book.update(id, { waiter_pid: process.pid });
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      const entry = book.get(id);
      if (process.ppid !== ownerPid || !entry || entry.waiter_pid !== process.pid) {
        clearInterval(timer);
        resolve(null);
        return;
      }
      if (entry.busy) {
        return;
      }
      const payload = book.collect(id);
      if (payload) {
        clearInterval(timer);
        book.update(id, {
          busy: true,
          waiter_pid: null,
          received: payload.job_id,
          received_at: Date.now(),
        });
        resolve(payload.prompt);
      }
    }, pollMs);
  });
}

// Run by Claude Code on the events set up in .claude/settings.json. Exit code 2
// is what wakes the conversation, so every other way out must be 0.
export async function runHook(env = process.env) {
  // `claude -p` and the SDK run unattended; nobody is talking to those.
  if (/^sdk/.test(env.CLAUDE_CODE_ENTRYPOINT || "")) {
    return 0;
  }
  const input = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!input.session_id) {
    return 0;
  }
  const book = new ConversationBook(env);
  if (input.hook_event_name === "SessionEnd") {
    book.remove(input.session_id);
    return 0;
  }
  recordEvent(book, input);
  // Waiting anywhere but Stop could hold up the person's own message. The hook left
  // waiting by the previous Stop stays through the next turn, so it covers an interrupt.
  if (input.hook_event_name !== "Stop") {
    return 0;
  }
  const prompt = await waitForBatch(book, input.session_id);
  if (!prompt) {
    return 0;
  }
  await new Promise((resolve) => process.stderr.write(prompt, resolve));
  return 2;
}
