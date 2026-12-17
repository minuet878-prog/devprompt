import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";

import { PromptStore } from "../src/store.mjs";

const source = fs.readFileSync(path.join(import.meta.dirname, "../src/overlay.js"), "utf8");
const [, body] = /\/\* helpers:start \*\/([\s\S]*)\/\* helpers:end \*\//.exec(source);
const helpers = new Function(`${body}; return helpers;`)();

describe("annotation toolbar", () => {
  test("names what was picked in everyday words", () => {
    assert.equal(helpers.nameOf("button", " 開始\n"), "「開始」按鈕");
    assert.equal(helpers.nameOf("h2", "我的紀錄"), "「我的紀錄」標題");
    assert.equal(helpers.nameOf("p", "一二三四五六七八九十一二三四"), "「一二三四五六七八九十一二…」文字");
    assert.equal(helpers.nameOf("div", ""), "區塊");
  });

  test("the small window stays on screen and off the picked part wherever there is room", () => {
    const size = { width: 340, height: 220 };
    for (const view of [{ width: 800, height: 600 }, { width: 1440, height: 900 }]) {
      for (let left = 0; left <= view.width - 100; left += 50) {
        for (let top = 0; top <= view.height - 40; top += 40) {
          const rect = { left, top, right: left + 100, bottom: top + 40 };
          const at = helpers.placeWindow({ click: { x: left + 90, y: top + 30 }, rect, size, view });
          assert.ok(at.left >= 12 && at.left + size.width <= view.width - 12, `x ${left},${top}`);
          assert.ok(at.top >= 12 && at.top + size.height <= view.height - 12, `y ${left},${top}`);
          const apart =
            at.left >= rect.right || at.left + size.width <= rect.left ||
            at.top >= rect.bottom || at.top + size.height <= rect.top;
          assert.ok(apart, `covers ${left},${top}`);
        }
      }
      const all = { left: 0, top: -400, right: view.width, bottom: 2000 };
      const at = helpers.placeWindow({ click: { x: view.width - 5, y: view.height - 5 }, rect: all, size, view });
      assert.ok(at.left + size.width <= view.width - 12 && at.top + size.height <= view.height - 12);
    }
  });

  test("says where a sent batch stands", () => {
    const say = (statuses, job, talking = true) =>
      helpers.progressText(statuses.map((status) => ({ status })), job, talking);
    assert.equal(say(["queued"], "queued"), "排隊中");
    assert.match(say(["queued"], "queued", false), /講一句話就會開始/);
    assert.equal(say(["processing"], "handed_off"), "AI 正在改");
    assert.match(say(["processing"], "stopped"), /請看 Claude 的對話/);
    assert.equal(say(["open", "done"], "done"), "");
    // Left from an earlier day: nobody is working on it now.
    assert.equal(say(["processing"], "idle"), "");
  });

  test("shows none of the words people asked to be rid of", () => {
    const shown = source.slice(source.indexOf('<div class="tool">')).replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(shown, /Agent|代理|MCP/);
    assert.doesNotMatch(shown, /["`>][^"`<]*[一-鿿][^"`<]*Prompt/);
  });

  test("an annotation can be reworded until it is sent", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dev-prompt-ui-"));
    try {
      const store = new PromptStore(path.join(dir, "items.json"));
      const item = store.add({ prompt: "大一點" });
      assert.equal(store.updatePrompt(item.id, " 再大一點 ").prompt, "再大一點");
      assert.throws(() => store.updatePrompt(item.id, "  "), /請輸入/);
      for (const status of ["queued", "processing", "done"]) {
        store.updateStatus(item.id, status);
        assert.equal(store.updatePrompt(item.id, "來不及了"), null);
      }
      assert.equal(store.load()[0].prompt, "再大一點");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
