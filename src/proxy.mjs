import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { AgentDispatcher } from "./dispatcher.mjs";
import { hasApiHeader, isLocalHost, isLoopbackHostname, refuseApiRequest } from "./guard.mjs";
import { PhoneAccess, stripPhoneCookie } from "./phone.mjs";
import { qrToSvg } from "./qr.mjs";
import { formatMarkdown } from "./store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OVERLAY_PATH = path.join(__dirname, "overlay.js");

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readRequestBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > limit) {
        reject(new Error("請求內容過大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function decompressBody(buffer, encoding) {
  const normalized = String(encoding || "")
    .trim()
    .toLowerCase();
  if (!normalized || normalized === "identity") {
    return buffer;
  }
  if (normalized === "gzip" || normalized === "x-gzip") {
    return zlib.gunzipSync(buffer);
  }
  if (normalized === "deflate") {
    return zlib.inflateSync(buffer);
  }
  if (normalized === "br") {
    return zlib.brotliDecompressSync(buffer);
  }
  return buffer;
}

export function adaptCspHeader(cspValue) {
  if (!cspValue) {
    return { header: null, nonce: null };
  }
  const directives = cspValue
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);

  let scriptNonce = null;
  let hasScriptSrc = false;
  let hasStyleSrc = false;
  let hasConnectSrc = false;

  const updated = directives.map((directive) => {
    const [name, ...tokens] = directive.split(/\s+/);
    const lower = name.toLowerCase();
    if (lower === "script-src") {
      hasScriptSrc = true;
      const nonceToken = tokens.find((t) => /^'nonce-[^']+'$/i.test(t));
      if (nonceToken) {
        scriptNonce = nonceToken.slice(7, -1);
      }
      if (!tokens.includes("'self'") && !nonceToken) {
        tokens.push("'self'");
      }
      return `${name} ${tokens.join(" ")}`;
    }
    if (lower === "style-src") {
      hasStyleSrc = true;
      if (!tokens.includes("'unsafe-inline'")) {
        tokens.push("'unsafe-inline'");
      }
      return `${name} ${tokens.join(" ")}`;
    }
    if (lower === "connect-src") {
      hasConnectSrc = true;
      if (!tokens.includes("'self'")) {
        tokens.push("'self'");
      }
      return `${name} ${tokens.join(" ")}`;
    }
    if (lower === "default-src") {
      if (!tokens.includes("'self'")) {
        tokens.push("'self'");
      }
      return `${name} ${tokens.join(" ")}`;
    }
    return directive;
  });

  if (!hasScriptSrc) {
    const defaultDir = directives.find((d) => d.toLowerCase().startsWith("default-src"));
    if (defaultDir) {
      const nonceToken = defaultDir.split(/\s+/).find((t) => /^'nonce-[^']+'$/i.test(t));
      if (nonceToken) {
        scriptNonce = nonceToken.slice(7, -1);
      }
    }
  }
  if (!hasStyleSrc && directives.some((d) => d.toLowerCase().startsWith("default-src"))) {
    updated.push("style-src 'self' 'unsafe-inline'");
  }
  if (!hasConnectSrc && directives.some((d) => d.toLowerCase().startsWith("default-src"))) {
    updated.push("connect-src 'self'");
  }

  return { header: updated.join("; "), nonce: scriptNonce };
}

export function injectOverlayScript(html, nonce) {
  const nonceAttr = nonce ? ` nonce="${nonce.replace(/"/g, "&quot;")}"` : "";
  const tag = `<script defer src="/__dev-prompt__/overlay.js" data-api-base="/__dev-prompt__/items/"${nonceAttr}></script>`;
  const closeBody = /<\/body\s*>/i;
  if (closeBody.test(html)) {
    return html.replace(closeBody, `${tag}\n</body>`);
  }
  return `${html}\n${tag}`;
}

export function rewriteSetCookie(cookieHeader) {
  const rewriteOne = (cookie) =>
    cookie
      .replace(/;\s*Secure\b/gi, "")
      .replace(/;\s*Domain=[^;]+/gi, "");
  if (Array.isArray(cookieHeader)) {
    return cookieHeader.map(rewriteOne);
  }
  return rewriteOne(cookieHeader);
}

function rewriteLocation(location, ownOrigins, visitorHost) {
  if (!location || !visitorHost) {
    return location;
  }
  for (const origin of ownOrigins) {
    if (location === origin || location.startsWith(`${origin}/`)) {
      return `http://${visitorHost}${location.slice(origin.length)}`;
    }
  }
  return location;
}

// A site on this computer is told the address the person really uses, so the links it
// builds work. A phone's address is swapped for the computer's, which the site allows.
// A site elsewhere only answers to its own name.
function rewriteUpstreamHeaders(reqHeaders, targetUrl, publicHost) {
  const headers = {};
  const visitorHost = reqHeaders.host || "";
  const upstreamHost = publicHost || targetUrl.host;
  const upstreamOrigin = publicHost ? `http://${publicHost}` : targetUrl.origin;
  for (const [key, value] of Object.entries(reqHeaders)) {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || value === undefined) {
      continue;
    }
    if (lower === "cookie") {
      const cookie = stripPhoneCookie(value);
      if (cookie) {
        headers.cookie = cookie;
      }
      continue;
    }
    if (lower === "origin" && value === `http://${visitorHost}`) {
      headers.origin = upstreamOrigin;
      continue;
    }
    if (lower === "referer") {
      try {
        const refUrl = new URL(value);
        if (refUrl.host === visitorHost) {
          headers.referer = `${upstreamOrigin}${refUrl.pathname}${refUrl.search}`;
          continue;
        }
      } catch {
        // Keep original referer if malformed.
      }
    }
    headers[lower] = value;
  }
  headers.host = upstreamHost;
  return headers;
}

// What a phone sees before it is paired. It carries nothing from the website.
// The script trades the code after # for a cookie, then opens the page.
const PAIR_PAGE = String.raw`<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>dev-prompt</title>
<style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 1.5rem; box-sizing: border-box; font: 1.25rem/1.6 -apple-system, "Noto Sans TC", sans-serif; color: #162235; background: #fff; text-align: center; text-wrap: balance; }
</style>
</head>
<body>
<p id="note" hidden>請在電腦上按「手機」，再掃一次條碼</p>
<script>
(async () => {
  const [, code, path] = /^#([\w-]+)(\/.*)?$/.exec(location.hash) || [];
  history.replaceState(null, "", location.pathname);
  if (code) {
    const res = await fetch("/__dev-prompt__/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Dev-Prompt": "1" },
      body: JSON.stringify({ code }),
    }).catch(() => null);
    if (res && res.ok) {
      location.replace(path || "/");
      return;
    }
  }
  document.getElementById("note").hidden = false;
})();
</script>
</body>
</html>`;

function sendPairPage(res, status) {
  const body = Buffer.from(PAIR_PAGE, "utf8");
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
  });
  res.end(body);
}

async function handleInternalRoute(
  req,
  res,
  pathname,
  store,
  dispatcher,
  phone,
  fromPhone,
  siteUrl,
  overlayPath
) {
  const refused = refuseApiRequest(req);
  if (refused || (pathname !== "/__dev-prompt__/overlay.js" && !hasApiHeader(req))) {
    sendJson(res, 403, { error: "只接受這個預覽送來的要求" });
    return true;
  }

  // Agents are told the address the person sees, not the hidden one behind it.
  dispatcher.targetUrl = siteUrl;

  if (pathname === "/__dev-prompt__/phone") {
    if (fromPhone) {
      sendJson(res, 403, { error: "只有電腦能開放手機" });
      return true;
    }
    if (req.method === "POST") {
      try {
        const raw = await readRequestBody(req);
        const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
        await phone.open(req.socket.localPort);
        sendJson(res, 200, { open: true, qr: qrToSvg(phone.newPairingUrl(body.path)) });
      } catch (err) {
        sendJson(res, err.statusCode || 500, { error: err.message });
      }
      return true;
    }
    if (req.method === "DELETE") {
      phone.close();
      sendJson(res, 200, { open: false });
      return true;
    }
    sendJson(res, 405, { error: "不支援的方法" });
    return true;
  }

  if (pathname === "/__dev-prompt__/overlay.js" && req.method === "GET") {
    const source = fs.readFileSync(overlayPath);
    res.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Content-Length": String(source.length),
      "Cache-Control": "no-store",
    });
    res.end(source);
    return true;
  }

  if (pathname === "/__dev-prompt__/prompts.md" && req.method === "GET") {
    const md = Buffer.from(formatMarkdown(store.load()), "utf8");
    res.writeHead(200, {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Length": String(md.length),
      "Cache-Control": "no-store",
    });
    res.end(md);
    return true;
  }

  if (pathname === "/__dev-prompt__/prompt-preview/" || pathname === "/__dev-prompt__/prompt-preview") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "不支援的方法" });
      return true;
    }
    const { items, prompt } = dispatcher.buildPreview();
    sendJson(res, 200, {
      open_count: items.length,
      prompt,
      ...dispatcher.getStatus(),
    });
    return true;
  }

  if (pathname === "/__dev-prompt__/dispatch/" || pathname === "/__dev-prompt__/dispatch") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "不支援的方法" });
      return true;
    }
    try {
      const raw = await readRequestBody(req);
      const body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
      const result = dispatcher.dispatch(body.item_ids || null, body.to || null);
      sendJson(res, 202, result);
    } catch (err) {
      sendJson(res, err.statusCode || 400, { error: err.message || "無法送給 Agent" });
    }
    return true;
  }

  if (
    pathname === "/__dev-prompt__/dispatch/status/" ||
    pathname === "/__dev-prompt__/dispatch/status"
  ) {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "不支援的方法" });
      return true;
    }
    sendJson(res, 200, dispatcher.getStatus());
    return true;
  }

  if (pathname === "/__dev-prompt__/wait/" || pathname === "/__dev-prompt__/wait") {
    if (req.method !== "GET") {
      sendJson(res, 405, { error: "不支援的方法" });
      return true;
    }
    const unregister = dispatcher.registerWaiter((payload) => {
      if (!res.writableEnded) {
        sendJson(res, 200, payload);
      }
    });
    req.on("close", unregister);
    return true;
  }

  if (pathname === "/__dev-prompt__/items/" || pathname === "/__dev-prompt__/items") {
    if (req.method === "GET") {
      sendJson(res, 200, {
        items: store.load(),
        ...dispatcher.getStatus(),
        phone: { allowed: !fromPhone, open: phone.isOpen },
      });
      return true;
    }
    if (req.method === "POST") {
      try {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw.toString("utf8"));
        const item = store.add({ ...body, target: siteUrl });
        sendJson(res, 201, { item });
      } catch (err) {
        sendJson(res, 400, { error: err.message || "請送出有效的 JSON 資料" });
      }
      return true;
    }
    sendJson(res, 405, { error: "不支援的方法" });
    return true;
  }

  if (pathname === "/__dev-prompt__/items/clear/" || pathname === "/__dev-prompt__/items/clear") {
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "不支援的方法" });
      return true;
    }
    store.clear();
    sendJson(res, 200, { cleared: true });
    return true;
  }

  const itemMatch = pathname.match(/^\/__dev-prompt__\/items\/([^/]+)\/?$/);
  if (itemMatch) {
    const itemId = decodeURIComponent(itemMatch[1]);
    if (req.method === "DELETE") {
      if (!store.remove(itemId)) {
        sendJson(res, 404, { error: "找不到這筆標註" });
        return true;
      }
      sendJson(res, 200, { deleted: itemId });
      return true;
    }
    if (req.method === "PATCH") {
      try {
        const raw = await readRequestBody(req);
        const body = JSON.parse(raw.toString("utf8"));
        const updated =
          body.prompt === undefined
            ? store.updateStatus(itemId, body.status, body.resolution || "")
            : store.updatePrompt(itemId, body.prompt);
        if (!updated) {
          sendJson(res, 404, { error: "找不到這筆標註" });
          return true;
        }
        sendJson(res, 200, { item: updated });
      } catch (err) {
        sendJson(res, 400, { error: err.message || "更新失敗" });
      }
      return true;
    }
    sendJson(res, 405, { error: "不支援的方法" });
    return true;
  }

  return false;
}

export function createProxyServer({
  target,
  store,
  dispatcher = null,
  conversations = null,
  projectDir = process.cwd(),
  agent = "auto",
  agentArgs = [],
  overlayPath = DEFAULT_OVERLAY_PATH,
  phoneOptions = {},
}) {
  const targetUrl = new URL(target);
  const isHttps = targetUrl.protocol === "https:";
  const transport = isHttps ? https : http;
  const upstreamPort = targetUrl.port ? Number(targetUrl.port) : isHttps ? 443 : 80;
  const targetIsLocal = !isHttps && isLoopbackHostname(targetUrl.hostname);
  const activeDispatcher =
    dispatcher ||
    new AgentDispatcher({
      store,
      projectDir,
      targetUrl: targetUrl.origin,
      agent,
      agentArgs,
      conversations,
    });

  // The address to tell the website about, or null to use the website's own.
  const publicHostFor = (req) => {
    if (!targetIsLocal) {
      return null;
    }
    return isPhone(req) ? `127.0.0.1:${req.socket.localPort}` : req.headers.host;
  };
  const isPhone = (req) => phone.isOpen && req.socket.localAddress === phone.address;

  // Decides who gets in, before anything of the website is sent.
  const admit = (req) => {
    if (!isPhone(req)) {
      return { allowed: isLocalHost(req.headers.host, req.socket.localPort) };
    }
    if (req.headers.host !== `${phone.address}:${phone.port}`) {
      return { allowed: false };
    }
    const cookie = phone.check(req.headers.cookie);
    return { allowed: cookie !== null, needsPairing: cookie === null, cookie };
  };

  const onRequest = async (req, res) => {
    const reqUrl = new URL(req.url || "/", "http://preview");
    const entry = admit(req);
    const fromPhone = isPhone(req);
    if (fromPhone && reqUrl.pathname === "/__dev-prompt__/pair") {
      if (req.method === "POST" && !refuseApiRequest(req) && hasApiHeader(req)) {
        const raw = await readRequestBody(req, 1024).catch(() => Buffer.alloc(0));
        let code = "";
        try {
          code = JSON.parse(raw.toString("utf8")).code;
        } catch {
          // Treated as a wrong code below.
        }
        // A phone already paired keeps its cookie; scanning again just lets it in.
        const cookie = entry.allowed ? entry.cookie : phone.pair(code);
        if (cookie) {
          res.setHeader("Set-Cookie", cookie);
        }
        sendJson(res, cookie === null ? 403 : 200, { paired: cookie !== null });
        return;
      }
      sendPairPage(res, 200);
      return;
    }
    if (entry.needsPairing) {
      sendPairPage(res, 403);
      return;
    }
    if (!entry.allowed) {
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden");
      return;
    }

    if (reqUrl.pathname.startsWith("/__dev-prompt__/")) {
      const handled = await handleInternalRoute(
        req,
        res,
        reqUrl.pathname,
        store,
        activeDispatcher,
        phone,
        fromPhone,
        targetIsLocal ? `http://${publicHostFor(req)}` : targetUrl.origin,
        overlayPath
      );
      if (handled) {
        return;
      }
    }

    const publicHost = publicHostFor(req);
    const upstreamPath = `${reqUrl.pathname}${reqUrl.search}`;
    const proxyReq = transport.request(
      {
        hostname: targetUrl.hostname,
        port: upstreamPort,
        method: req.method,
        path: upstreamPath,
        headers: rewriteUpstreamHeaders(req.headers, targetUrl, publicHost),
      },
      (upstreamRes) => {
        const headers = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          const lower = key.toLowerCase();
          if (HOP_BY_HOP_HEADERS.has(lower) || value === undefined) {
            continue;
          }
          headers[lower] = value;
        }

        if (headers.location) {
          headers.location = rewriteLocation(
            headers.location,
            publicHost ? [targetUrl.origin, `http://${publicHost}`] : [targetUrl.origin],
            req.headers.host || ""
          );
        }
        if (headers["set-cookie"]) {
          headers["set-cookie"] = rewriteSetCookie(headers["set-cookie"]);
        }
        if (entry.cookie) {
          headers["set-cookie"] = [...(headers["set-cookie"] || []), entry.cookie];
        }

        const contentType = String(headers["content-type"] || "").toLowerCase();
        const isHtml =
          contentType.includes("text/html") &&
          req.method !== "HEAD" &&
          upstreamRes.statusCode !== 204 &&
          upstreamRes.statusCode !== 304;

        if (!isHtml) {
          res.writeHead(upstreamRes.statusCode || 502, headers);
          upstreamRes.pipe(res);
          return;
        }

        const chunks = [];
        upstreamRes.on("data", (chunk) => chunks.push(chunk));
        upstreamRes.on("end", () => {
          try {
            const rawBuffer = Buffer.concat(chunks);
            const plainBuffer = decompressBody(rawBuffer, headers["content-encoding"]);
            const html = plainBuffer.toString("utf8");

            const cspResult = adaptCspHeader(headers["content-security-policy"]);
            if (cspResult.header) {
              headers["content-security-policy"] = cspResult.header;
            }
            delete headers["content-encoding"];
            delete headers["content-length"];
            delete headers.etag;

            const injected = Buffer.from(injectOverlayScript(html, cspResult.nonce), "utf8");
            headers["content-length"] = String(injected.length);
            res.writeHead(upstreamRes.statusCode || 200, headers);
            res.end(injected);
          } catch (err) {
            res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
            res.end(`dev-prompt 代理處理頁面失敗：${err.message}`);
          }
        });
      }
    );

    proxyReq.on("error", (err) => {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end(
        `dev-prompt 連不到目標伺服器 ${targetUrl.origin}（${err.message}）。請確認你的開發伺服器正在執行。`
      );
    });

    req.pipe(proxyReq);
  };

  const onUpgrade = (req, socket, head) => {
    if (!admit(req).allowed) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    const upstreamSocket = isHttps
      ? tls.connect({
          host: targetUrl.hostname,
          port: upstreamPort,
          servername: targetUrl.hostname,
        })
      : net.connect({ host: targetUrl.hostname, port: upstreamPort });

    upstreamSocket.on("connect", () => {
      const headers = rewriteUpstreamHeaders(req.headers, targetUrl, publicHostFor(req));
      headers.connection = req.headers.connection || "Upgrade";
      headers.upgrade = req.headers.upgrade || "websocket";
      const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
      for (const [key, value] of Object.entries(headers)) {
        if (Array.isArray(value)) {
          for (const item of value) {
            lines.push(`${key}: ${item}`);
          }
        } else {
          lines.push(`${key}: ${value}`);
        }
      }
      upstreamSocket.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head && head.length) {
        upstreamSocket.write(head);
      }
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });

    const cleanup = () => {
      socket.destroy();
      upstreamSocket.destroy();
    };
    upstreamSocket.on("error", cleanup);
    socket.on("error", cleanup);
  };

  const phone = new PhoneAccess({ ...phoneOptions, handler: onRequest, onUpgrade });
  const server = http.createServer(onRequest);
  server.on("upgrade", onUpgrade);
  server.phone = phone;
  server.on("close", () => phone.close());
  // For closing the preview: cuts phones off and puts unsent batches back.
  server.release = () => {
    phone.close();
    activeDispatcher.close();
  };
  return server;
}
