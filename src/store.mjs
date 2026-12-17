import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MAX_PROMPT_LENGTH = 2000;
const MAX_FIELD_LENGTH = 500;
// open → queued once sent, so a later send skips it → processing once a conversation
// has it → done.
export const STATUSES = ["open", "queued", "processing", "done"];

export function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function cleanText(value, limit = MAX_FIELD_LENGTH) {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().slice(0, limit);
}

function cleanIntDict(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const result = {};
  for (const key of keys) {
    if (typeof value[key] === "number" && Number.isFinite(value[key])) {
      result[key] = Math.round(value[key]);
    }
  }
  return result;
}

export class PromptStore {
  constructor(filePath) {
    this.filePath = path.resolve(filePath);
  }

  load() {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  save(items) {
    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = path.join(dir, `.dev-prompts.${crypto.randomBytes(4).toString("hex")}.tmp`);
    const payload = `${JSON.stringify(items, null, 2)}\n`;
    try {
      fs.writeFileSync(tmpPath, payload, "utf8");
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
      throw err;
    }
  }

  add(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("資料格式不正確");
    }
    const prompt = cleanText(input.prompt, MAX_PROMPT_LENGTH);
    if (!prompt) {
      throw new Error("請輸入想修改的內容");
    }
    const viewport = cleanIntDict(input.viewport, ["width", "height"]);
    const width = viewport.width || 0;
    const item = {
      id: crypto.randomBytes(4).toString("hex"),
      created_at: formatTimestamp(),
      status: "open",
      target: cleanText(input.target),
      url: cleanText(input.url),
      page_title: cleanText(input.page_title),
      viewport,
      device: width > 0 && width < 768 ? "mobile" : "desktop",
      selector: cleanText(input.selector),
      tag: cleanText(input.tag, 40),
      text: cleanText(input.text, 200),
      attributes: cleanText(input.attributes, 200),
      rect: cleanIntDict(input.rect, ["top", "left", "width", "height"]),
      prompt,
    };
    const items = this.load();
    items.push(item);
    this.save(items);
    return item;
  }

  updateStatus(id, status, resolution = "") {
    if (!STATUSES.includes(status)) {
      throw new Error("狀態只能是 open、queued、processing 或 done");
    }
    const items = this.load();
    let updated = null;
    for (const item of items) {
      if (item.id === id) {
        item.status = status;
        if (resolution) {
          item.resolution = cleanText(resolution, 500);
        } else if (status === "open") {
          delete item.resolution;
        }
        updated = item;
        break;
      }
    }
    if (!updated) {
      return null;
    }
    this.save(items);
    return updated;
  }

  // Rewords an annotation that has not been sent yet. Returns null when it is gone or sent.
  updatePrompt(id, text) {
    const prompt = cleanText(text, MAX_PROMPT_LENGTH);
    if (!prompt) {
      throw new Error("請輸入想修改的內容");
    }
    const items = this.load();
    const item = items.find((entry) => entry.id === id && (entry.status || "open") === "open");
    if (!item) {
      return null;
    }
    item.prompt = prompt;
    this.save(items);
    return item;
  }

  // Moves the given items to `status`, but only those currently in one of `from`.
  setStatusMany(ids, status, from = STATUSES) {
    const wanted = new Set(ids);
    const items = this.load();
    let count = 0;
    for (const item of items) {
      if (wanted.has(item.id) && from.includes(item.status || "open")) {
        item.status = status;
        count += 1;
      }
    }
    if (count > 0) {
      this.save(items);
    }
    return count;
  }

  // "all" finishes what was sent to the agent. Items added since then are still
  // open and unsent, so they stay; with nothing processing (the agent read the
  // file itself), every open item counts.
  markDone(idOrAll, resolution = "") {
    const wanted = Array.isArray(idOrAll) ? idOrAll : [idOrAll];
    const all = wanted.includes("all");
    const items = this.load();
    const anyProcessing = items.some((item) => item.status === "processing");
    const finishes = (item) =>
      anyProcessing ? item.status === "processing" : item.status !== "done";
    let count = 0;
    for (const item of items) {
      if (all ? finishes(item) : wanted.includes(item.id)) {
        item.status = "done";
        if (resolution) {
          item.resolution = cleanText(resolution, 500);
        }
        count += 1;
      }
    }
    if (count > 0) {
      this.save(items);
    }
    return count;
  }

  remove(id) {
    const items = this.load();
    const next = items.filter((item) => item.id !== id);
    if (next.length === items.length) {
      return false;
    }
    this.save(next);
    return true;
  }

  clear() {
    this.save([]);
  }
}

export function formatMarkdown(items) {
  const openItems = items.filter((item) => item.status !== "done");
  if (!openItems.length) {
    return "目前沒有待處理的標註。\n";
  }
  return (
    openItems
      .map((item, idx) => {
        const device = item.device === "mobile" ? "手機" : "電腦";
        const size =
          item.viewport && item.viewport.width
            ? `${item.viewport.width}×${item.viewport.height}`
            : "";
        const targetText = item.text ? `「${item.text}」` : "";
        const attrs = item.attributes ? `\n   - 屬性：\`${item.attributes}\`` : "";
        const processing =
          { queued: " · 排隊中", processing: " · 處理中" }[item.status] || "";
        return [
          `${idx + 1}. **${item.url || "/"}**（${device}${size ? ` ${size}` : ""}${processing}） \`#${item.id}\``,
          `   - 元件：\`${item.selector || `<${item.tag || "element"}>`}\` ${targetText}`.trimEnd() +
            attrs,
          `   - 需求：${item.prompt}`,
        ].join("\n");
      })
      .join("\n\n") + "\n"
  );
}
