import crypto from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";

import { readJson, stateDir, writeJson } from "./state.mjs";

const COOKIE = "dev_prompt_phone";
const CODE_TTL_MS = 5 * 60 * 1000;
const PHONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 60 * 60 * 1000;

const hash = (value) => crypto.createHash("sha256").update(value).digest("hex");
const newSecret = () => crypto.randomBytes(16).toString("base64url");

// Wi-Fi is en0 on a Mac; VPN and container addresses cannot be reached by the phone.
export function findLanAddress(interfaces = os.networkInterfaces()) {
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const info of list || []) {
      const isPrivate = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(info.address);
      if (info.family === "IPv4" && !info.internal && isPrivate) {
        found.push({ name, address: info.address });
      }
    }
  }
  found.sort((a, b) => Number(/^(en|wl|eth)/.test(b.name)) - Number(/^(en|wl|eth)/.test(a.name)));
  return found[0]?.address || null;
}

export function readPhoneCookie(cookieHeader = "") {
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === COOKIE) {
      return rest.join("=");
    }
  }
  return "";
}

// The website behind the preview has no use for this cookie, so it never sees it.
export function stripPhoneCookie(cookieHeader) {
  return cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part && !part.startsWith(`${COOKIE}=`))
    .join("; ");
}

export class PhoneAccess {
  constructor({ handler, onUpgrade, env = process.env, now = Date.now, findAddress = findLanAddress }) {
    this.handler = handler;
    this.onUpgrade = onUpgrade;
    this.file = path.join(stateDir(env), "phones.json");
    this.now = now;
    this.findAddress = findAddress;
    this.server = null;
    this.sockets = new Set();
    this.address = null;
    this.port = null;
    this.codes = new Map();
  }

  get isOpen() {
    return this.server !== null;
  }

  async open(port) {
    const address = this.findAddress();
    if (this.isOpen && this.address === address) {
      return;
    }
    this.close();
    if (!address) {
      const err = new Error("電腦沒有連上 Wi-Fi");
      err.statusCode = 503;
      throw err;
    }
    const server = http.createServer(this.handler);
    server.on("upgrade", this.onUpgrade);
    server.on("connection", (socket) => {
      this.sockets.add(socket);
      socket.on("close", () => this.sockets.delete(socket));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, address, resolve);
    });
    this.server = server;
    this.address = address;
    this.port = server.address().port;
  }

  close() {
    this.codes.clear();
    if (!this.server) {
      return;
    }
    this.server.close();
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();
    this.server = null;
    this.address = null;
    this.port = null;
  }

  // The code sits after #, so it stays out of every request line and log.
  newPairingUrl(returnPath = "/") {
    const code = newSecret();
    this.codes.clear();
    this.codes.set(hash(code), this.now() + CODE_TTL_MS);
    const safePath = /^\/(?![/\\])/.test(returnPath) && returnPath.length <= 80 ? returnPath : "/";
    return `http://${this.address}:${this.port}/__dev-prompt__/pair#${code}${safePath}`;
  }

  // Returns the cookie to set, or null when the code is wrong, used or too old.
  pair(code) {
    const key = hash(String(code || ""));
    const expires = this.codes.get(key);
    this.codes.delete(key);
    if (!expires || expires < this.now()) {
      return null;
    }
    const secret = newSecret();
    this._save([...this._phones(), { hash: hash(secret), seen_at: this.now() }]);
    return this._cookie(secret);
  }

  // Returns null for an unknown phone, else the cookie to renew ("" when not due yet).
  check(cookieHeader) {
    const secret = readPhoneCookie(cookieHeader);
    if (!secret) {
      return null;
    }
    const phones = this._phones();
    const phone = phones.find((entry) => entry.hash === hash(secret));
    if (!phone) {
      return null;
    }
    if (this.now() - phone.seen_at < TOUCH_EVERY_MS) {
      return "";
    }
    phone.seen_at = this.now();
    this._save(phones);
    return this._cookie(secret);
  }

  _cookie(secret) {
    return `${COOKIE}=${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${PHONE_TTL_MS / 1000}`;
  }

  _phones() {
    const saved = readJson(this.file);
    return (Array.isArray(saved) ? saved : []).filter(
      (entry) => this.now() - entry.seen_at < PHONE_TTL_MS
    );
  }

  _save(phones) {
    writeJson(this.file, phones);
  }
}
