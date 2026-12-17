import fs from "node:fs";
import path from "node:path";

import { findProjectRoot, isAlive, readJson, removeFile, stateDir, writeJson } from "./state.mjs";

const cleanId = (id) => String(id || "").replace(/[^\w-]/g, "");

// The open conversations on this computer, one small file each. The hook running
// inside a conversation writes them; the preview reads them and leaves an
// annotation batch in a conversation's inbox for its hook to pick up.
export class ConversationBook {
  constructor(env = process.env) {
    this.dir = path.join(stateDir(env), "conversations");
    this.inboxDir = path.join(stateDir(env), "inbox");
  }

  _file(id) {
    return path.join(this.dir, `${cleanId(id)}.json`);
  }

  _inbox(id) {
    return path.join(this.inboxDir, `${cleanId(id)}.json`);
  }

  get(id) {
    return readJson(this._file(id));
  }

  update(id, changes) {
    const next = { ...(this.get(id) || {}), ...changes, id };
    writeJson(this._file(id), next);
    return next;
  }

  remove(id) {
    removeFile(this._file(id));
    removeFile(this._inbox(id));
  }

  // Conversations in this project folder, the one last spoken to first.
  list(projectDir) {
    const root = findProjectRoot(projectDir);
    let names = [];
    try {
      names = fs.readdirSync(this.dir).filter((name) => name.endsWith(".json"));
    } catch {
      return [];
    }
    const found = [];
    for (const name of names) {
      const entry = readJson(path.join(this.dir, name));
      if (!entry || !entry.id) {
        continue;
      }
      if (!isAlive(entry.owner_pid)) {
        this.remove(entry.id);
        continue;
      }
      // Without a waiting hook an idle conversation cannot be woken.
      if (entry.root === root && (entry.busy || isAlive(entry.waiter_pid))) {
        found.push(entry);
      }
    }
    return found.sort((a, b) => (b.spoke_at || 0) - (a.spoke_at || 0));
  }

  deliver(id, payload) {
    writeJson(this._inbox(id), { ...payload, server_pid: process.pid });
  }

  // True when the batch was still there, so nobody has read it.
  withdraw(id) {
    return removeFile(this._inbox(id));
  }

  // Called by the hook. Renaming makes sure only one reader gets the batch.
  collect(id) {
    const claimed = `${this._inbox(id)}.${process.pid}`;
    try {
      fs.renameSync(this._inbox(id), claimed);
    } catch {
      return null;
    }
    const payload = readJson(claimed);
    removeFile(claimed);
    // A preview that died without cleaning up must not start work later.
    return payload && isAlive(payload.server_pid) ? payload : null;
  }
}
