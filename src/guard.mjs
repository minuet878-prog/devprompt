export const API_HEADER = "x-dev-prompt";

const LOOPBACK_NAMES = ["127.0.0.1", "localhost", "[::1]"];

export function isLoopbackHostname(hostname) {
  return LOOPBACK_NAMES.includes(hostname) || hostname === "::1";
}

// A page on another domain can point its name at 127.0.0.1; its Host gives it away.
export function isLocalHost(hostHeader, port) {
  return LOOPBACK_NAMES.some((name) => hostHeader === `${name}:${port}`);
}

// Returns why a request to dev-prompt's own routes is refused, or "" to allow it.
// Browsers send Origin or Sec-Fetch-Site; the command line sends neither.
export function refuseApiRequest(req) {
  const { origin, host } = req.headers;
  if (origin !== undefined && origin !== `http://${host}`) {
    return "cross-origin";
  }
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin") {
    return "cross-site";
  }
  return "";
}

// Another site cannot add this header without asking first, and nothing here says yes.
export function hasApiHeader(req) {
  return req.headers[API_HEADER] === "1";
}
