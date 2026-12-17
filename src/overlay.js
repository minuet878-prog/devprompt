(() => {
  // Plain functions, kept apart so the tests can run them without a browser.
  /* helpers:start */
  const helpers = {
    // "「開始」按鈕": what was picked, in words anyone can read.
    nameOf(tag, text) {
      const kinds = { button: "按鈕", a: "連結", img: "圖片", svg: "圖示", input: "輸入欄", textarea: "輸入欄", select: "選單", p: "文字", span: "文字", li: "文字", label: "文字" };
      const kind = /^h[1-6]$/.test(tag) ? "標題" : kinds[tag] || "區塊";
      const short = String(text || "").replace(/\s+/g, " ").trim();
      if (!short) {
        return kind;
      }
      return `「${short.length > 12 ? `${short.slice(0, 12)}…` : short}」${kind}`;
    },

    // Where the small window goes: beside the picked part without covering it, and
    // never past the edge. A part that fills the view leaves no room beside it, so
    // the window then opens at the click.
    placeWindow({ click, rect, size, view }) {
      const gap = 12;
      const clamp = (value, length, max) => Math.max(gap, Math.min(value, max - length - gap));
      const left = clamp(click.x - 40, size.width, view.width);
      const top = clamp(click.y - 40, size.height, view.height);
      if (rect.bottom + gap + size.height + gap <= view.height) {
        return { left, top: Math.max(gap, rect.bottom + gap) };
      }
      if (rect.top - gap - size.height >= gap) {
        return { left, top: Math.min(rect.top, view.height) - gap - size.height };
      }
      if (rect.right + gap + size.width + gap <= view.width) {
        return { left: rect.right + gap, top };
      }
      if (rect.left - gap - size.width >= gap) {
        return { left: rect.left - gap - size.width, top };
      }
      return {
        left: clamp(click.x + gap, size.width, view.width),
        top: clamp(click.y + gap, size.height, view.height),
      };
    },

    // Where the sent annotations stand, in one line; empty when there is nothing to say.
    progressText(items, jobStatus, hasConversation) {
      const has = (status) => items.some((item) => item.status === status);
      if (has("queued")) {
        return hasConversation ? "排隊中" : "還沒有對話收到，到 Claude 講一句話就會開始";
      }
      if (has("processing") && jobStatus === "stopped") {
        return "AI 停下來了，請看 Claude 的對話";
      }
      if (has("processing") && ["handed_off", "running"].includes(jobStatus)) {
        return "AI 正在改";
      }
      return "";
    },
  };
  /* helpers:end */

  const scriptEl = document.currentScript;
  if (!scriptEl || document.getElementById("dev-prompt-host")) {
    return;
  }

  const apiBase = scriptEl.dataset.apiBase || "/__dev-prompt__/items/";
  const rootBase = apiBase.replace(/items\/?$/, "");

  // The header is what tells our own requests from another site's.
  async function api(url, method = "GET", body = undefined) {
    const res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: {
        "X-Dev-Prompt": "1",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  }

  const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  const ICONS = {
    mark: icon('<path d="M4 5h16v11H11l-4 4v-4H4z"/><path d="M12 8v5M9.5 10.5h5"/>'),
    list: icon('<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>'),
    send: icon('<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>'),
    phone: icon('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
    close: icon('<path d="m6 9 6 6 6-6"/>'),
    bigger: icon('<path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"/>'),
    smaller: icon('<path d="M19 11h-6V5M13 11l7-7M5 13h6v6M11 13l-7 7"/>'),
    pen: icon('<path d="M4 20l1-4L16.5 4.5l3 3L8 19z"/>'),
    done: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  };

  const host = document.createElement("div");
  host.id = "dev-prompt-host";
  // Inline and important: no rule of the site can restyle or hide the tool.
  host.style.setProperty("all", "initial", "important");
  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host { --ink: #17171a; --line: rgba(255, 255, 255, 0.1); --hover: #333338; --blue: #2563eb; --keyboard: 0px; --view-top: 0px; }
      * { box-sizing: border-box; }
      [hidden] { display: none !important; }
      .tool {
        color: #ffffff;
        font: 400 16px/1.45 -apple-system, BlinkMacSystemFont, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif;
        letter-spacing: 0.01em;
        -webkit-font-smoothing: antialiased;
        -webkit-text-size-adjust: 100%;
        text-align: left;
      }
      button, textarea, select { font: inherit; letter-spacing: inherit; color: inherit; }
      button {
        margin: 0; padding: 0; border: 0; background: none; cursor: pointer;
        touch-action: manipulation; -webkit-tap-highlight-color: transparent;
        transition: transform 0.12s ease-out, background-color 0.14s, opacity 0.14s;
      }
      button:active:not(:disabled) { transform: scale(0.94); }
      button:disabled { cursor: default; }
      :focus-visible { outline: 3px solid #7db0ff; outline-offset: 2px; }
      svg { display: block; width: 24px; height: 24px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }

      .fab, .bar, .pop, .panel, .note {
        position: fixed; z-index: 2147483640; background: var(--ink); border: 1px solid var(--line);
        box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2), 0 12px 32px -8px rgba(0, 0, 0, 0.45);
      }
      .fab, .bar { right: 20px; bottom: calc(env(safe-area-inset-bottom, 0px) + 20px); }
      .fab { width: 64px; height: 64px; border-radius: 18px; display: grid; place-content: center; justify-items: center; gap: 2px; font-size: 14px; font-weight: 500; line-height: 1.15; }
      .badge { position: absolute; top: -6px; right: -6px; min-width: 24px; height: 24px; padding: 0 6px; border-radius: 12px; background: var(--blue); color: #ffffff; font-size: 14px; font-weight: 600; line-height: 24px; text-align: center; }
      .bar { display: flex; gap: 2px; padding: 6px; border-radius: 14px; transform-origin: right center; }
      .bar.grow { animation: grow 0.16s ease-out; }
      .bar button { position: relative; width: 62px; min-height: 58px; border-radius: 9px; display: grid; place-content: center; justify-items: center; gap: 3px; color: #d4d4da; font-size: 14px; font-weight: 500; line-height: 1.2; }
      .bar button:hover:not(:disabled) { background: var(--hover); }
      .bar button[aria-pressed="true"] { background: var(--blue); color: #ffffff; }
      .bar button:disabled { opacity: 0.45; }
      .bar button:active:not(:disabled) svg, .fab:active svg { animation: bump 0.28s ease-out; }
      .bar button.sent { color: #4ade80; opacity: 1; }
      .bar button.sent svg { animation: bump 0.4s ease-out; }
      .bar .badge { top: 0; right: 3px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; line-height: 20px; }

      .box { position: fixed; z-index: 2147483600; border: 3px solid var(--blue); border-radius: 8px; background: rgba(37, 99, 235, 0.08); pointer-events: none; }
      .box.moving { transition: left 0.16s ease-out, top 0.16s ease-out, width 0.16s ease-out, height 0.16s ease-out; }

      /* The button is 44px so a finger hits it; the dot drawn inside is smaller. */
      .pin { position: fixed; z-index: 2147483610; left: 0; top: 0; padding: 6px; }
      .pin:focus-visible { outline: 0; }
      .pin:focus-visible em { outline: 3px solid #7db0ff; outline-offset: 2px; }
      .pin em {
        display: flex; align-items: center; height: 32px; max-width: 32px; overflow: hidden; font-style: normal;
        border: 2px solid #ffffff; border-radius: 16px; background: var(--blue); box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
        font-size: 15px; font-weight: 500; white-space: nowrap; transition: max-width 0.22s ease-out;
      }
      .pin:active:not(:disabled) { transform: none; }
      .pin.new em { animation: drop 0.34s cubic-bezier(0.3, 1.5, 0.5, 1); }
      .pin b { flex: none; width: 28px; font-weight: 600; text-align: center; }
      .pin span { max-width: 130px; overflow: hidden; text-overflow: ellipsis; }
      .pin i { flex: none; display: flex; gap: 3px; align-items: center; margin: 0 10px 0 8px; padding-left: 8px; border-left: 1px solid rgba(255, 255, 255, 0.4); font-style: normal; }
      .pin i svg { width: 16px; height: 16px; }
      .pin:disabled em { background: #5b6270; }
      .pin.show, .pin:focus-visible { z-index: 2147483611; }
      .pin.show em, .pin:focus-visible em { max-width: 260px; }
      @media (hover: hover) { .pin:hover:not(:disabled) { z-index: 2147483611; } .pin:hover:not(:disabled) em { max-width: 260px; } }

      .pop {
        width: 340px; padding: 16px; border-radius: 26px; background: rgba(30, 30, 33, 0.92);
        -webkit-backdrop-filter: blur(22px) saturate(1.6); backdrop-filter: blur(22px) saturate(1.6); animation: pop 0.14s ease-out;
      }
      .pop-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
      .pop-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #c4c4cc; font-size: 15px; font-weight: 500; }
      .pop-size { flex: none; display: flex; margin-right: -8px; }
      .pop-size button { display: flex; gap: 4px; align-items: center; min-height: 44px; margin: -6px 0; padding: 0 8px; border-radius: 22px; color: #dcdce2; font-size: 15px; font-weight: 500; white-space: nowrap; }
      .pop-size svg { width: 18px; height: 18px; }
      textarea { display: block; width: 100%; height: 88px; padding: 10px 12px; border: 0; border-radius: 16px; background: rgba(255, 255, 255, 0.1); font-size: 17px; line-height: 1.45; resize: none; }
      textarea::placeholder { color: #c9c9d0; opacity: 1; }
      textarea:focus-visible { outline: 2px solid #7db0ff; outline-offset: 0; }
      .row { display: flex; align-items: center; gap: 4px; margin-top: 12px; }
      .btn { min-height: 44px; padding: 0 16px; border-radius: 22px; color: #e6e6ea; font-size: 16px; font-weight: 500; white-space: nowrap; }
      .btn:hover, .pop-size button:hover { background: rgba(255, 255, 255, 0.12); }
      .btn.main { padding: 0 22px; background: var(--blue); color: #ffffff; font-weight: 600; }
      .btn.main:hover { background: #3b74f2; }
      .push { margin-right: auto; }
      .error { margin: 10px 0 0; color: #fca5a5; font-size: 15px; }

      .panel { right: 20px; bottom: calc(env(safe-area-inset-bottom, 0px) + 100px); width: 360px; max-height: min(60vh, 560px); overflow: auto; overscroll-behavior: contain; padding: 8px 14px; border-radius: 14px; animation: pop 0.14s ease-out; }
      .item { display: flex; align-items: center; border-bottom: 1px solid var(--line); }
      .item:last-child { border-bottom: 0; }
      .item-main { flex: 1; display: flex; gap: 12px; align-items: center; min-width: 0; min-height: 60px; margin: 2px -8px; padding: 8px; border-radius: 10px; text-align: left; font-weight: 500; }
      button.item-main:hover { background: var(--hover); }
      .item-main > b { flex: none; width: 28px; height: 28px; border-radius: 14px; background: var(--blue); font-size: 15px; font-weight: 600; line-height: 28px; text-align: center; }
      .item-main.busy > b { background: #5b6270; }
      .item-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
      .item-text small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #aeaeb7; font-size: 15px; font-weight: 400; }
      .act { flex: none; display: flex; gap: 4px; align-items: center; color: #9dbdff; font-size: 15px; font-weight: 500; }
      .act svg { width: 18px; height: 18px; }
      button.act { min-height: 44px; padding: 0 10px; border-radius: 9px; }
      button.act:hover { background: var(--hover); }
      .quiet { margin: 14px 0; color: #c4c4cc; }
      .to { display: flex; align-items: center; gap: 4px; padding: 6px 0; border-bottom: 1px solid var(--line); color: #c4c4cc; font-size: 15px; white-space: nowrap; }
      .to select { flex: 1; min-width: 0; min-height: 44px; padding: 0 8px; border: 0; border-radius: 9px; background: var(--ink); color: #ffffff; font-weight: 500; text-overflow: ellipsis; }
      details { border-top: 1px solid var(--line); }
      summary { min-height: 44px; line-height: 44px; color: #c4c4cc; font-size: 15px; cursor: pointer; }
      details p { margin: 0 0 10px; color: #aeaeb7; font-size: 15px; overflow-wrap: anywhere; }
      .foot { display: flex; justify-content: flex-end; border-top: 1px solid var(--line); }

      .note { left: 50%; bottom: calc(env(safe-area-inset-bottom, 0px) + 104px); transform: translateX(-50%); max-width: calc(100vw - 24px); min-height: 48px; padding: 11px 20px; border-radius: 12px; font-weight: 500; text-align: center; }
      button.note { width: max-content; background: #15803d; font-weight: 600; }
      button.note:active:not(:disabled) { transform: translateX(-50%) scale(0.96); }

      .phone { left: 50%; top: 50%; transform: translate(-50%, -50%); width: min(340px, calc(100vw - 24px)); }
      .phone-title { font-weight: 600; }
      .qr { width: 100%; height: auto; border-radius: 16px; background: #ffffff; stroke: none; }
      .qr path { fill: #000000; }
      .phone p { margin: 12px 0 0; text-align: center; }

      @media (max-width: 640px) {
        .fab, .bar { right: 12px; bottom: calc(env(safe-area-inset-bottom, 0px) + 12px); }
        .pop:not(.phone) { left: 8px !important; right: 8px; top: auto !important; bottom: calc(env(safe-area-inset-bottom, 0px) + 8px + var(--keyboard)); width: auto; animation: rise 0.18s ease-out; }
        .pop.on-top:not(.phone) { top: calc(env(safe-area-inset-top, 0px) + 8px + var(--view-top)) !important; bottom: auto; animation: pop 0.14s ease-out; }
        .panel { left: 8px; right: 8px; bottom: calc(env(safe-area-inset-bottom, 0px) + 92px); width: auto; }
        .note { bottom: calc(env(safe-area-inset-bottom, 0px) + 96px); }
      }
      @keyframes grow { from { opacity: 0; transform: scale(0.7, 0.9); } }
      @keyframes pop { from { opacity: 0; scale: 0.94; } }
      @keyframes rise { from { opacity: 0; translate: 0 40px; } }
      @keyframes drop { from { opacity: 0; scale: 0.2; } }
      @keyframes bump { 40% { transform: scale(1.28); } 70% { transform: scale(0.94); } }
      @media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
    </style>

    <div class="tool">
      <div class="box" data-el="box" hidden></div>
      <div data-el="pins"></div>

      <button type="button" class="fab" data-el="fab" data-action="open">${ICONS.mark}標註<span class="badge" data-el="fabCount" hidden></span></button>
      <div class="bar" data-el="bar" role="toolbar" aria-label="標註" hidden>
        <button type="button" data-el="pickBtn" data-action="pick" aria-pressed="false">${ICONS.mark}標註</button>
        <button type="button" data-el="listBtn" data-action="list" aria-pressed="false">${ICONS.list}清單<span class="badge" data-el="listCount" hidden></span></button>
        <button type="button" data-el="sendBtn" data-action="send"></button>
        <button type="button" data-el="phoneBtn" data-action="phone" aria-pressed="false" hidden>${ICONS.phone}手機</button>
        <button type="button" data-action="close">${ICONS.close}收起</button>
      </div>

      <div class="pop" data-el="pop" role="dialog" aria-labelledby="pop-name" hidden>
        <div class="pop-top">
          <div class="pop-name" id="pop-name" data-el="popName"></div>
          <div class="pop-size">
            <button type="button" data-el="smaller" data-action="smaller">${ICONS.smaller}框小一點</button>
            <button type="button" data-el="bigger" data-action="bigger">${ICONS.bigger}框大一點</button>
          </div>
        </div>
        <textarea data-el="input" maxlength="2000" placeholder="想怎麼改？" aria-label="想怎麼改？"></textarea>
        <p class="error" data-el="popError" role="alert" hidden></p>
        <div class="row" data-el="newRow">
          <button type="button" class="btn push" data-action="cancel">取消</button>
          <button type="button" class="btn" data-action="send-now">直接送出</button>
          <button type="button" class="btn main" data-action="add">加入</button>
        </div>
        <div class="row" data-el="editRow">
          <button type="button" class="btn push" data-action="delete">刪除</button>
          <button type="button" class="btn" data-action="cancel">取消</button>
          <button type="button" class="btn main" data-action="save">改好</button>
        </div>
      </div>

      <div class="panel" data-el="panel" role="region" aria-label="清單" hidden>
        <label class="to" data-el="sendTo">送給：<select data-el="sendToSelect"></select></label>
        <p class="error" data-el="jobError" hidden></p>
        <div data-el="list"></div>
        <details data-el="doneBox"><summary data-el="doneTitle"></summary><div data-el="doneList"></div></details>
        <div class="foot" data-el="foot">
          <button type="button" class="act" data-el="copyBtn" data-action="copy">複製</button>
          <button type="button" class="act" data-el="clearBtn" data-action="clear">清空</button>
        </div>
      </div>

      <div class="pop phone" data-el="phone" role="dialog" aria-label="用手機掃描" hidden>
        <div class="pop-top"><div class="phone-title">用手機掃描</div><button type="button" class="btn" data-action="hide-phone">關閉</button></div>
        <svg class="qr" data-el="qr" role="img" aria-label="條碼"><path></path></svg>
        <p data-el="phoneText" role="status"></p>
        <div class="row"><button type="button" class="btn push" data-el="closePhone" data-action="close-phone">關閉手機連線</button></div>
      </div>

      <div class="note" data-el="note" role="status" hidden></div>
      <button type="button" class="note" data-el="reload" data-action="reload" hidden>改好了，按這裡看新畫面</button>
    </div>
  `;
  // Beside <body>, so a site that moves or clips its body does not move the tool.
  document.documentElement.appendChild(host);

  const el = {};
  for (const node of shadow.querySelectorAll("[data-el]")) {
    el[node.dataset.el] = node;
  }

  let items = [];
  let job = { status: "idle" };
  let conversations = [];
  let targetId = null;
  // Set once the person picks a conversation themselves; until then the server decides.
  let chosenId = null;
  // Something sent earlier has been finished since this page was loaded.
  let finished = false;

  let open = false;
  let picking = false;
  let listOpen = false;
  // The small window: which part it is about, and the annotation when changing one.
  let picked = null;
  let editing = null;
  let smallerParts = [];
  let clickAt = { x: 0, y: 0 };
  let busy = false;

  let toast = "";
  let toastTimer = null;
  let pollTimer = null;
  let sentTimer = null;
  let clearTimer = null;

  const pageUrl = () => `${window.location.pathname}${window.location.search}`;
  const isSmallScreen = () => window.innerWidth <= 640;
  const isWriting = () => !el.pop.hidden;
  const activeItems = () => items.filter((item) => item.status !== "done");
  const openItems = () => items.filter((item) => item.status === "open");

  /* ---------- what was picked ---------- */

  function escapeIdent(value) {
    return window.CSS && typeof window.CSS.escape === "function"
      ? window.CSS.escape(value)
      : String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  }

  function findBySelector(selector) {
    try {
      return selector ? document.querySelector(selector) : null;
    } catch {
      return null;
    }
  }

  function buildSelector(target) {
    const parts = [];
    let node = target;
    while (node && node !== document.body && node !== document.documentElement) {
      if (node.id) {
        parts.unshift(`#${escapeIdent(node.id)}`);
        break;
      }
      let part = node.tagName.toLowerCase();
      const classes = Array.from(node.classList || []).filter(Boolean).slice(0, 3);
      if (classes.length) {
        part += `.${classes.map(escapeIdent).join(".")}`;
      }
      const sameTag = node.parentElement
        ? Array.from(node.parentElement.children).filter((child) => child.tagName === node.tagName)
        : [];
      if (sameTag.length > 1) {
        part += `:nth-of-type(${sameTag.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      // Long enough to read, and leading back to this very part.
      if (parts.length >= 5 && findBySelector(parts.join(" > ")) === target) {
        break;
      }
      node = node.parentElement;
    }
    return parts.join(" > ");
  }

  function describe(target) {
    const attributes = [];
    for (const name of ["aria-label", "alt", "name", "href", "type", "role", "data-testid"]) {
      const value = target.getAttribute(name);
      if (value) {
        attributes.push(`${name}=${value.slice(0, 60)}`);
      }
    }
    const text = target.innerText || target.textContent || "";
    return {
      tag: target.tagName.toLowerCase(),
      text: text.replace(/\s+/g, " ").trim().slice(0, 120),
      label: target.getAttribute("aria-label") || target.getAttribute("alt") || "",
      attributes: attributes.join(" | "),
      selector: buildSelector(target),
    };
  }

  // A line inside an icon means nothing by itself; take the icon.
  const wholePart = (target) => target.closest("svg") || target;

  const canGrow = () =>
    Boolean(picked?.parentElement) && ![document.body, document.documentElement].includes(picked.parentElement);

  /* ---------- drawing ---------- */

  function setText(node, text) {
    if (node.textContent !== text) {
      node.textContent = text;
    }
  }

  function moveBox(target) {
    const rect = target?.getBoundingClientRect();
    el.box.hidden = !rect || (!rect.width && !rect.height);
    if (el.box.hidden) {
      return;
    }
    Object.assign(el.box.style, {
      left: `${rect.left - 5}px`,
      top: `${rect.top - 5}px`,
      width: `${rect.width + 10}px`,
      height: `${rect.height + 10}px`,
    });
  }

  function placePop() {
    if (isSmallScreen()) {
      return;
    }
    const at = helpers.placeWindow({
      click: clickAt,
      rect: picked
        ? picked.getBoundingClientRect()
        : { left: clickAt.x, right: clickAt.x, top: clickAt.y, bottom: clickAt.y },
      size: { width: el.pop.offsetWidth, height: el.pop.offsetHeight },
      view: { width: window.innerWidth, height: window.innerHeight },
    });
    el.pop.style.left = `${at.left}px`;
    el.pop.style.top = `${at.top}px`;
  }

  const pinNodes = new Map();

  function makePin(item) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "pin new show";
    node.dataset.action = "edit";
    node.dataset.id = item.id;
    node.innerHTML = `<em><b></b><span></span><i>${ICONS.pen}修改</i></em>`;
    setTimeout(() => node.classList.remove("new", "show"), 2800);
    return node;
  }

  function drawPins() {
    const shown = new Set();
    if (open && !isWriting()) {
      activeItems().forEach((item, index) => {
        const target = item.url === pageUrl() ? findBySelector(item.selector) : null;
        const rect = target?.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) {
          return;
        }
        shown.add(item.id);
        let node = pinNodes.get(item.id);
        if (!node) {
          node = makePin(item);
          if (!item.isNew) {
            node.classList.remove("new", "show");
          }
          pinNodes.set(item.id, node);
          el.pins.appendChild(node);
        }
        setText(node.querySelector("b"), String(index + 1));
        setText(node.querySelector("span"), item.prompt);
        node.disabled = item.status !== "open";
        node.setAttribute("aria-label", `${index + 1} ${item.prompt} 修改`);
        // The label opens towards the side that has room for it.
        const x = Math.max(18, Math.min(rect.right, window.innerWidth - 18));
        const openLeft = x + 250 > window.innerWidth;
        node.style.left = openLeft ? "auto" : `${x - 22}px`;
        node.style.right = openLeft ? `${document.documentElement.clientWidth - x - 22}px` : "auto";
        node.style.top = `${rect.top - 22 + (rect.top < 18 && rect.bottom > 18 ? 18 - rect.top : 0)}px`;
      });
    }
    for (const [id, node] of pinNodes) {
      if (!shown.has(id)) {
        node.remove();
        pinNodes.delete(id);
      }
    }
  }

  function makeRow(item, index) {
    const row = document.createElement("div");
    row.className = "item";
    const isOpen = item.status === "open";
    const main = document.createElement(isOpen ? "button" : "div");
    main.className = `item-main${isOpen ? "" : " busy"}`;
    if (isOpen) {
      main.type = "button";
      main.dataset.action = "edit";
      main.dataset.id = item.id;
    }
    const number = document.createElement("b");
    number.textContent = String(index + 1);
    const text = document.createElement("div");
    text.className = "item-text";
    const where = document.createElement("small");
    const place = helpers.nameOf(item.tag, item.text);
    where.textContent = item.url === pageUrl() ? place : `${place} ${item.url}`;
    text.append(item.prompt, where);
    main.append(number, text);
    row.append(main);
    if (isOpen) {
      const edit = document.createElement("span");
      edit.className = "act";
      edit.innerHTML = `${ICONS.pen}修改`;
      main.append(edit);
    } else {
      const back = document.createElement("button");
      back.type = "button";
      back.className = "act";
      back.dataset.action = "back";
      back.dataset.id = item.id;
      back.textContent = "退回";
      row.append(back);
    }
    return row;
  }

  let listShown = "";
  function drawList() {
    el.panel.hidden = !listOpen || isWriting();
    if (el.panel.hidden) {
      listShown = "";
      return;
    }
    const names = conversations.map((entry) => [entry.id, entry.title]);
    const wanted = JSON.stringify([items, names, pageUrl()]);
    if (wanted !== listShown) {
      // Redrawn only on a real change, so a poll does not pull the list from under a finger.
      listShown = wanted;
      const active = activeItems();
      if (active.length) {
        el.list.replaceChildren(...active.map(makeRow));
      } else {
        const empty = document.createElement("p");
        empty.className = "quiet";
        empty.textContent = "還沒有標註";
        el.list.replaceChildren(empty);
      }
      const done = items.filter((item) => item.status === "done").reverse();
      el.doneBox.hidden = !done.length;
      setText(el.doneTitle, `已完成（${done.length}）`);
      el.doneList.replaceChildren(
        ...done.map((item) => {
          const line = document.createElement("p");
          line.textContent = item.prompt;
          return line;
        })
      );
      el.foot.hidden = !items.length;
      el.copyBtn.hidden = !openItems().length;
      el.sendTo.hidden = !conversations.length;
      el.sendToSelect.replaceChildren(
        ...conversations.map((entry) => new Option(entry.title || entry.id.slice(0, 8), entry.id))
      );
    }
    const current = conversations.some((entry) => entry.id === chosenId) ? chosenId : targetId;
    el.sendToSelect.value = current || "";
    el.jobError.hidden = !(job.status === "error" && job.error);
    setText(el.jobError, job.error || "");
  }

  function setPressed(node, on) {
    node.setAttribute("aria-pressed", String(on));
  }

  function draw() {
    const writing = isWriting();
    const waiting = openItems().length;
    el.fab.hidden = open || writing;
    el.bar.hidden = !open || writing;
    for (const badge of [el.fabCount, el.listCount]) {
      badge.hidden = !waiting;
      setText(badge, String(waiting));
    }
    setPressed(el.pickBtn, picking);
    setPressed(el.listBtn, listOpen);
    const sent = sentTimer !== null;
    const sendLook = sent ? `${ICONS.done}送出了` : `${ICONS.send}送出`;
    if (el.sendBtn.dataset.look !== String(sent)) {
      el.sendBtn.dataset.look = String(sent);
      el.sendBtn.innerHTML = sendLook;
      el.sendBtn.classList.toggle("sent", sent);
    }
    el.sendBtn.disabled = sent || !waiting || job.status === "running";

    const progress = helpers.progressText(items, job.status, conversations.length > 0);
    const covered = writing || listOpen || !el.phone.hidden;
    const text = toast || progress;
    setText(el.note, text);
    el.note.hidden = covered || !text || (!open && !toast);
    el.reload.hidden = covered || Boolean(text) || !finished;

    if (!writing && !picking) {
      el.box.hidden = true;
    }
    drawList();
    drawPins();
  }

  function showToast(text) {
    toast = text;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast = "";
      draw();
    }, 3200);
    draw();
  }

  /* ---------- opening, picking, writing ---------- */

  function setOpen(next) {
    // Only when the person opens it: after a reload the toolbar is simply there.
    el.bar.classList.toggle("grow", next);
    open = next;
    if (!open) {
      picking = false;
      listOpen = false;
    }
    try {
      // Kept across pages of this tab, so going through a site does not close the toolbar.
      window.sessionStorage.setItem("dev-prompt-open", open ? "1" : "");
    } catch {
      // Storage can be turned off; the toolbar then starts closed on every page.
    }
  }

  function setPicking(next) {
    picking = next;
    if (picking) {
      listOpen = false;
    }
  }

  function openPop({ target, item = null, at }) {
    picked = target;
    editing = item;
    smallerParts = [];
    clickAt = at;
    listOpen = false;
    el.popError.hidden = true;
    el.input.value = item ? item.prompt : "";
    el.newRow.hidden = Boolean(item);
    el.editRow.hidden = !item;
    el.box.classList.remove("moving");
    el.pop.hidden = false;
    updatePop();
    draw();
    el.input.focus({ preventScroll: true });
    if (isSmallScreen()) {
      revealPicked();
    }
  }

  function updatePop() {
    const info = picked ? describe(picked) : null;
    setText(
      el.popName,
      info
        ? helpers.nameOf(info.tag, info.text || info.label)
        : helpers.nameOf(editing.tag, editing.text)
    );
    el.bigger.hidden = Boolean(editing) || !canGrow();
    el.smaller.hidden = Boolean(editing) || !smallerParts.length;
    moveBox(picked);
    placePop();
  }

  const view = window.visualViewport;
  const visibleArea = () =>
    view ? { height: view.height, top: view.offsetTop } : { height: window.innerHeight, top: 0 };

  // On a phone the window sits at the bottom; bring the picked part above it.
  // Parts that cannot scroll clear (a fixed menu, the end of the page) get the window on top.
  function revealPicked() {
    el.pop.classList.remove("on-top");
    if (!picked) {
      return;
    }
    // Not measured from the window itself: it is still sliding in.
    const { height, top } = visibleArea();
    const size = el.pop.offsetHeight + 8;
    const room = top + height - size - 16;
    let rect = picked.getBoundingClientRect();
    if (rect.bottom > room && rect.top > 24) {
      window.scrollBy({ top: Math.min(rect.bottom - room, rect.top - 24), behavior: "instant" });
      rect = picked.getBoundingClientRect();
      if (rect.bottom > room + 16 && rect.top > top + size) {
        el.pop.classList.add("on-top");
      }
    }
    moveBox(picked);
  }

  function closePop() {
    el.pop.hidden = true;
    picked = null;
    hovered = null;
    moveBox(null);
    editing = null;
    smallerParts = [];
    draw();
  }

  function resizePicked(next) {
    picked = next;
    el.box.classList.add("moving");
    updatePop();
  }

  function showPopError(text) {
    setText(el.popError, text);
    el.popError.hidden = false;
    placePop();
  }

  // Runs one save at a time, and keeps what was written when it does not work out.
  async function savePop(work) {
    const prompt = el.input.value.trim();
    if (!prompt) {
      el.input.focus();
      return;
    }
    if (busy) {
      return;
    }
    busy = true;
    try {
      await work(prompt);
    } catch {
      showPopError("預覽已經關掉了");
    } finally {
      busy = false;
    }
  }

  const addPicked = (sendNow) =>
    savePop(async (prompt) => {
      const info = describe(picked);
      const rect = picked.getBoundingClientRect();
      const { ok, data } = await api(apiBase, "POST", {
        url: pageUrl(),
        page_title: document.title,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        selector: info.selector,
        tag: info.tag,
        text: info.text || info.label,
        attributes: info.attributes,
        rect: {
          top: Math.round(rect.top),
          left: Math.round(rect.left),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        prompt,
      });
      if (!ok) {
        showPopError("送不出去，請再試一次");
        return;
      }
      items.push({ ...data.item, isNew: !sendNow });
      finished = false;
      if (sendNow) {
        // Sending right away means the person is done picking; show how it goes instead.
        picking = false;
      }
      closePop();
      if (sendNow) {
        await send([data.item.id]);
      }
    });

  const saveEdit = () =>
    savePop(async (prompt) => {
      const { ok } = await api(`${apiBase}${encodeURIComponent(editing.id)}/`, "PATCH", { prompt });
      if (!ok) {
        showPopError("送不出去，請再試一次");
        await refresh();
        return;
      }
      closePop();
      await refresh();
    });

  /* ---------- talking to the preview ---------- */

  async function refresh() {
    let result;
    try {
      result = await api(apiBase);
    } catch {
      return; // The preview may be restarting; the next round tries again.
    }
    if (!result.ok) {
      return;
    }
    const { data } = result;
    const before = new Map(items.map((item) => [item.id, item.status]));
    items = (Array.isArray(data.items) ? data.items : []).map((item) => ({
      ...item,
      status: item.status || "open",
    }));
    if (
      items.some(
        (item) => item.status === "done" && ["queued", "processing"].includes(before.get(item.id))
      )
    ) {
      finished = true;
    }
    const failed = data.job?.status === "error" && job.status !== "error" && job.status !== "idle";
    job = data.job || job;
    conversations = Array.isArray(data.conversations) ? data.conversations : [];
    targetId = data.target_id || null;
    if (data.phone) {
      el.phoneBtn.hidden = !data.phone.allowed;
      showPhoneState(data.phone.open);
    }
    if (failed) {
      showToast("送不出去，請再試一次");
    } else {
      draw();
    }
  }

  // Always on, so a phone and a computer showing the same page both learn of a change.
  function schedulePoll() {
    clearTimeout(pollTimer);
    const waiting = job.status === "running" || items.some((item) => item.status === "queued");
    const working = items.some((item) => item.status === "processing");
    pollTimer = setTimeout(
      async () => {
        if (!document.hidden) {
          await refresh();
        }
        schedulePoll();
      },
      waiting ? 1000 : working ? 2000 : 5000
    );
  }

  async function send(ids = null) {
    try {
      const { ok } = await api(`${rootBase}dispatch/`, "POST", {
        ...(ids ? { item_ids: ids } : {}),
        ...(chosenId ? { to: chosenId } : {}),
      });
      if (!ok) {
        showToast("送不出去，請再試一次");
        await refresh();
        return;
      }
      picking = false;
      listOpen = false;
      finished = false;
      clearTimeout(sentTimer);
      sentTimer = setTimeout(() => {
        sentTimer = null;
        draw();
      }, 1500);
      await refresh();
      schedulePoll();
    } catch {
      showToast("預覽已經關掉了");
    }
  }

  async function change(url, method, body) {
    try {
      const { ok } = await api(url, method, body);
      if (!ok) {
        showToast("送不出去，請再試一次");
      }
    } catch {
      showToast("預覽已經關掉了");
    }
    await refresh();
  }

  async function copyAll() {
    try {
      const { data } = await api(`${rootBase}prompt-preview/`);
      if (!data.prompt) {
        return;
      }
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(data.prompt);
      } else {
        const area = document.createElement("textarea");
        area.value = data.prompt;
        shadow.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
      }
      el.copyBtn.textContent = "已複製";
      setTimeout(() => (el.copyBtn.textContent = "複製"), 1500);
    } catch {
      showToast("送不出去，請再試一次");
    }
  }

  function askToClear() {
    if (clearTimer === null) {
      el.clearBtn.textContent = "確定清空？";
      clearTimer = setTimeout(stopAskingToClear, 3000);
      return;
    }
    stopAskingToClear();
    change(`${apiBase}clear/`, "POST");
  }

  function stopAskingToClear() {
    clearTimeout(clearTimer);
    clearTimer = null;
    el.clearBtn.textContent = "清空";
  }

  /* ---------- phone ---------- */

  function showPhoneState(isOpen) {
    setPressed(el.phoneBtn, isOpen);
    el.closePhone.hidden = !isOpen;
  }

  async function openPhone() {
    try {
      const { ok, data } = await api(`${rootBase}phone`, "POST", { path: pageUrl() });
      if (ok) {
        el.qr.setAttribute("viewBox", `0 0 ${data.qr.size} ${data.qr.size}`);
        el.qr.querySelector("path").setAttribute("d", data.qr.path);
      }
      el.qr.toggleAttribute("hidden", !ok);
      setText(el.phoneText, ok ? "手機要連同一個 Wi-Fi" : data.error || "送不出去，請再試一次");
      showPhoneState(ok);
      picking = false;
      listOpen = false;
      el.phone.hidden = false;
      draw();
    } catch {
      showToast("預覽已經關掉了");
    }
  }

  function hidePhone() {
    el.phone.hidden = true;
    draw();
  }

  async function closePhone() {
    hidePhone();
    await change(`${rootBase}phone`, "DELETE");
  }

  /* ---------- events ---------- */

  function editItem(id, node) {
    const item = items.find((entry) => entry.id === id);
    if (!item || item.status !== "open") {
      return;
    }
    const target = item.url === pageUrl() ? findBySelector(item.selector) : null;
    if (target) {
      const rect = target.getBoundingClientRect();
      if (rect.top < 0 || rect.bottom > window.innerHeight) {
        target.scrollIntoView({ block: "center" });
      }
    }
    const from = (target || node).getBoundingClientRect();
    openPop({ target, item, at: { x: from.left + Math.min(from.width, 80) / 2, y: from.top } });
  }

  const actions = {
    open() {
      setOpen(true);
      setPicking(true);
      refresh();
    },
    close: () => setOpen(false),
    pick: () => setPicking(!picking),
    list() {
      listOpen = !listOpen;
      picking = false;
      refresh();
    },
    send: () => send(),
    phone: openPhone,
    "hide-phone": hidePhone,
    "close-phone": closePhone,
    cancel: closePop,
    bigger() {
      smallerParts.push(picked);
      resizePicked(picked.parentElement);
    },
    smaller: () => resizePicked(smallerParts.pop()),
    add: () => addPicked(false),
    "send-now": () => addPicked(true),
    save: saveEdit,
    delete() {
      const { id } = editing;
      closePop();
      change(`${apiBase}${encodeURIComponent(id)}/`, "DELETE");
    },
    edit: (node) => editItem(node.dataset.id, node),
    back: (node) => change(`${apiBase}${encodeURIComponent(node.dataset.id)}/`, "PATCH", { status: "open" }),
    copy: copyAll,
    clear: askToClear,
    reload: () => window.location.reload(),
  };

  shadow.addEventListener("click", (event) => {
    const node = event.target instanceof Element ? event.target.closest("[data-action]") : null;
    if (node && !node.disabled) {
      actions[node.dataset.action](node);
      draw();
    }
  });

  function onEscape() {
    if (!el.phone.hidden) {
      hidePhone();
    } else if (isWriting()) {
      closePop();
    } else if (listOpen) {
      listOpen = false;
    } else if (picking) {
      picking = false;
    } else {
      return false;
    }
    draw();
    return true;
  }

  // Keys typed into the tool stay in it, so a site's own shortcuts do not fire.
  for (const type of ["keydown", "keyup", "keypress"]) {
    shadow.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type !== "keydown" || event.isComposing) {
        return;
      }
      if (event.key === "Escape") {
        onEscape();
      } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && isWriting()) {
        event.preventDefault();
        if (editing) {
          saveEdit();
        } else {
          addPicked(false);
        }
      }
    });
  }
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && event.target !== host && onEscape()) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true
  );

  el.sendToSelect.addEventListener("change", () => {
    chosenId = el.sendToSelect.value;
  });

  const isPage = (target) => target instanceof Element && target !== host;

  document.addEventListener(
    "click",
    (event) => {
      if (!picking || !isPage(event.target)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      // While writing, a stray click on the page must not throw the text away.
      if (!isWriting() && ![document.body, document.documentElement].includes(event.target)) {
        openPop({ target: wholePart(event.target), at: { x: event.clientX, y: event.clientY } });
      }
    },
    true
  );

  let hovered = null;
  document.addEventListener(
    "pointermove",
    (event) => {
      if (picking && !isWriting() && event.pointerType === "mouse") {
        const target = isPage(event.target) ? wholePart(event.target) : null;
        hovered = [document.body, document.documentElement].includes(target) ? null : target;
        moveBox(hovered);
      }
    },
    true
  );

  let frame = 0;
  function follow() {
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (isWriting()) {
          el.box.classList.remove("moving");
          moveBox(picked);
          placePop();
        } else if (picking) {
          moveBox(hovered);
        }
        drawPins();
      });
    }
  }
  window.addEventListener("scroll", follow, { capture: true, passive: true });
  window.addEventListener("resize", follow);
  // Pages change without scrolling too: images load, sections open, apps swap pages.
  setInterval(() => {
    if (open && !document.hidden) {
      follow();
    }
  }, 600);

  // Keeps the window above the phone's on-screen keyboard.
  function followKeyboard() {
    const hiddenBelow = Math.max(0, window.innerHeight - view.height - view.offsetTop);
    host.style.setProperty("--keyboard", `${Math.round(hiddenBelow)}px`);
    host.style.setProperty("--view-top", `${Math.round(view.offsetTop)}px`);
  }
  if (view) {
    view.addEventListener("resize", () => {
      followKeyboard();
      if (isWriting() && isSmallScreen()) {
        revealPicked();
      }
    });
    view.addEventListener("scroll", followKeyboard);
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refresh().then(schedulePoll);
    }
  });

  try {
    open = window.sessionStorage.getItem("dev-prompt-open") === "1";
  } catch {
    // Starts closed.
  }
  draw();
  refresh().then(schedulePoll);
})();
