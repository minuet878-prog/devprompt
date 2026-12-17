import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Shared by the preview and the conversation hook, which are separate processes.
export function stateDir(env = process.env) {
  return env.DEV_PROMPT_HOME || path.join(os.homedir(), ".dev-prompt");
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function removeFile(file) {
  try {
    fs.unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

// Where a conversation record ends now, so lines added later can be told apart.
export function recordSize(file) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

export function recordHas(file, from, pattern) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const length = Math.max(0, fs.fstatSync(fd).size - from);
    const added = Buffer.alloc(length);
    fs.readSync(fd, added, 0, length, from);
    return pattern.test(added.toString("utf8"));
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

export function isAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

// The nearest folder holding .git. A worktree kept inside the main folder has its
// own, so a conversation there never counts as being in the main folder.
export function findProjectRoot(dir) {
  let start = path.resolve(dir);
  try {
    start = fs.realpathSync(start);
  } catch {
    // Keep the unresolved path if the folder is gone.
  }
  for (let node = start; ; node = path.dirname(node)) {
    if (fs.existsSync(path.join(node, ".git"))) {
      return node;
    }
    if (path.dirname(node) === node) {
      return start;
    }
  }
}
