// Z-Library JS source: port of ZLibraryParser.kt, ZLibrarySourceAdapter.kt and
// DiamWallChallengeParser.kt behaviour against the host bridge (fetch, parseHtml,
// queryAll, text, attr, powSha1Solve, applyCookies).

const ZLIBRARY_HOSTS = ["z-library.sk", "z-lib.sk", "1lib.sk", "z-lib.gl", "z-lib.gd", "go-to-library.sk", "library-access.sk"];

const SIZE_RE = /^([\d]+(?:[.,]\d+)?)\s*([kmgt]?b)$/i;
const SCHEME_RE = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//;

function normalize(value) {
  return String(value == null ? "" : value).replace(/\u00a0/g, " ").trim().replace(/\s+/g, " ");
}

function stripBom(htmlText) {
  return String(htmlText == null ? "" : htmlText).replace(/^\uFEFF/, "");
}

function optional(value) {
  const n = normalize(value);
  return n ? n : null;
}

function parsePageUrl(pageUrl) {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]+)([^?#]*)((?:\?[^#]*)?)(#.*)?$/.exec(String(pageUrl || ""));
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), host: m[2], path: m[3] || "", query: m[4] || "" };
}

function resolveDotSegments(path) {
  const out = [];
  for (const seg of path.split("/")) {
    if (seg === ".") continue;
    if (seg === "..") { out.pop(); continue; }
    out.push(seg);
  }
  let joined = out.join("/");
  if (path.startsWith("/") && !joined.startsWith("/")) joined = "/" + joined;
  return joined;
}

// attr() returns raw hrefs, so every link is absolutized against the page URL here.
function absolutize(href, pageUrl) {
  if (href == null) return null;
  const raw = String(href).trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const page = parsePageUrl(pageUrl);
  if (!page) return raw;
  const origin = page.scheme + "://" + page.host;
  if (raw.startsWith("//")) return page.scheme + ":" + raw;
  if (raw.startsWith("?")) return origin + (page.path || "/") + raw;
  if (raw.startsWith("#")) return origin + (page.path || "/") + page.query + raw;
  if (raw.startsWith("/")) return origin + raw;
  const dir = page.path.includes("/") ? page.path.slice(0, page.path.lastIndexOf("/") + 1) : "/";
  const q = raw.indexOf("?");
  const relPath = q >= 0 ? raw.slice(0, q) : raw;
  const suffix = q >= 0 ? raw.slice(q) : "";
  return origin + resolveDotSegments(dir + relPath) + suffix;
}

function hostOf(url) {
  const page = parsePageUrl(url);
  if (!page) return null;
  let host = page.host;
  const at = host.lastIndexOf("@");
  if (at >= 0) host = host.slice(at + 1);
  const colon = host.indexOf(":");
  if (colon >= 0) host = host.slice(0, colon);
  return host ? host.toLowerCase() : null;
}

function parseYear(textValue) {
  const n = normalize(textValue);
  if (!/^\d+$/.test(n)) return null;
  const year = parseInt(n, 10);
  return year >= 1 && year <= 9999 ? year : null;
}

function parseSizeBytes(textValue) {
  const m = SIZE_RE.exec(normalize(textValue));
  if (!m) return null;
  const amount = parseFloat(m[1].replace(",", "."));
  if (Number.isNaN(amount)) return null;
  const mult = { b: 1, kb: 1024, mb: 1024 * 1024, gb: 1024 * 1024 * 1024, tb: 1024 * 1024 * 1024 * 1024 }[m[2].toLowerCase()];
  return mult == null ? null : Math.trunc(amount * mult);
}

function assetFormat(textValue) {
  const v = normalize(textValue).toLowerCase();
  return v === "epub" || v === "pdf" ? v : null;
}

function setOptional(item, key, value) {
  if (value != null && String(value).trim() !== "") item[key] = value;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hexOrDecimal(literal) {
  if (literal == null) return null;
  const s = String(literal);
  if (/^0x/i.test(s)) {
    const n = parseInt(s.slice(2), 16);
    return Number.isNaN(n) ? null : n;
  }
  const n = parseInt(s, 10);
  return Number.isNaN(n) ? null : n;
}

// --- DiamWallChallengeParser port (QuickJS-safe: manual word-boundary checks, no lookbehind) ---

function diamWallRotationCall(htmlText) {
  const re = /\}\s*\)?\s*\(\s*([A-Za-z_$][\w$]*)\s*,\s*(0x[0-9a-fA-F]+|\d+)\s*\)/g;
  let m;
  while ((m = re.exec(htmlText)) != null) {
    const start = Math.max(0, m.index - 400);
    const helper = htmlText.slice(start, m.index);
    if (!/\[\s*['"]shift['"]\s*]\s*\(\s*\)/.test(helper)) continue;
    const count = hexOrDecimal(m[2]);
    if (count == null) continue;
    return { arrayName: m[1], count: count };
  }
  return null;
}

function diamWallConfigArray(htmlText, arrayName) {
  const re = new RegExp(escapeRegExp(arrayName) + "\\s*=\\s*\\[([^\\]]*)\\]", "g");
  let m;
  while ((m = re.exec(htmlText)) != null) {
    if (m.index > 0 && /[\w$]/.test(htmlText.charAt(m.index - 1))) continue;
    const literal = m[1];
    const values = [];
    const litRe = /'([^'\\]*)'|"([^"\\]*)"/g;
    let sm;
    while ((sm = litRe.exec(literal)) != null) values.push(sm[1] != null ? sm[1] : (sm[2] || ""));
    return values.length > 0 ? values : null;
  }
  return null;
}

function diamWallAccessorBase(htmlText, accessorName, arrayName) {
  const defRe = new RegExp(escapeRegExp(accessorName) + "\\s*=\\s*function\\s*\\(\\s*([A-Za-z_$][\\w$]*)\\s*(?:,\\s*[A-Za-z_$][\\w$]*\\s*)?\\)\\s*\\{", "g");
  let m;
  while ((m = defRe.exec(htmlText)) != null) {
    if (m.index > 0 && /[\w$]/.test(htmlText.charAt(m.index - 1))) continue;
    const arg = m[1];
    const rest = htmlText.slice(defRe.lastIndex);
    const bodyRe = new RegExp("^\\s*(?:" + escapeRegExp(arg) + "\\s*=\\s*" + escapeRegExp(arg) + "\\s*-\\s*(0x[0-9a-fA-F]+|\\d+)\\s*;)?[\\s\\S]{0,200}?" + escapeRegExp(arrayName) + "\\s*\\[\\s*" + escapeRegExp(arg) + "\\s*]");
    const bm = bodyRe.exec(rest);
    if (!bm) continue;
    return hexOrDecimal(bm[1] ? bm[1] : "0");
  }
  return null;
}

function diamWallComparisonOffset(htmlText, seedVar) {
  const re = new RegExp("parseInt\\s*\\(\\s*(['\"])0x\\1\\s*\\+\\s*" + escapeRegExp(seedVar) + "\\s*\\[\\s*(0x[0-9a-fA-F]+|\\d+)\\s*\\]");
  const m = re.exec(htmlText);
  if (m) return hexOrDecimal(m[2]);
  // Fallback: scan parseInt occurrences manually if the backreference regex misbehaves.
  let idx = 0;
  while (idx < htmlText.length) {
    const at = htmlText.indexOf("parseInt", idx);
    if (at < 0) break;
    const rest = htmlText.slice(at);
    const tail = new RegExp("^parseInt\\s*\\(\\s*(['\"])0x\\1\\s*\\+\\s*" + escapeRegExp(seedVar) + "\\s*\\[\\s*(0x[0-9a-fA-F]+|\\d+)\\s*\\]").exec(rest);
    if (tail) return hexOrDecimal(tail[2]);
    idx = at + 8;
  }
  return null;
}

function parseDiamWall(htmlText) {
  const source = String(htmlText == null ? "" : htmlText);
  const rotation = diamWallRotationCall(source);
  if (!rotation) return null;
  const config = diamWallConfigArray(source, rotation.arrayName);
  if (!config) return null;
  const shift = ((rotation.count % config.length) + config.length) % config.length;
  const rotated = config.slice(shift).concat(config.slice(0, shift));

  const seedInitRe = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*\(\s*(['"]?)(0x[0-9a-fA-F]+|\d+)\3\s*\)/g;
  let m;
  while ((m = seedInitRe.exec(source)) != null) {
    if (m.index > 0 && /[\w$]/.test(source.charAt(m.index - 1))) continue;
    const seedVariable = m[1];
    const accessorName = m[2];
    const accessorIndex = hexOrDecimal(m[4]);
    if (accessorIndex == null) continue;
    const base = diamWallAccessorBase(source, accessorName, rotation.arrayName);
    if (base == null) continue;
    const seedPos = accessorIndex - base;
    if (seedPos < 0 || seedPos >= rotated.length) continue;
    const seed = rotated[seedPos];
    if (!/^[0-9a-fA-F]{32,}$/.test(seed)) continue;
    const offset = diamWallComparisonOffset(source, seedVariable);
    if (offset == null) continue;
    if (offset < 0 || offset >= seed.length) continue;
    const digit = parseInt(seed.charAt(offset), 16);
    if (Number.isNaN(digit)) continue;
    return { seed: seed, comparisonByteIndex: digit };
  }
  return null;
}

// --- Bridge fetch with single DiamWall solve ---

function isBridgeFailure(res) {
  return res != null && typeof res === "object" && ("challenge" in res || "rateLimited" in res || "refused" in res || "error" in res);
}

function isBridgeSuccess(res) {
  return res != null && typeof res === "object" && typeof res.body === "string" && !isBridgeFailure(res);
}

async function fetchSafe(url) {
  try {
    return await fetch(url);
  } catch (e) {
    return { outcome: "error", message: String((e && e.message) || e || "fetch failed") };
  }
}

async function fetchWithChallenge(url) {
  const res = await fetchSafe(url);
  if (!res || !res.challenge) return { res: res, solved: null };
  if (!res.challenge.solvable) return { res: res, solved: null };
  const ch = parseDiamWall(res.body);
  if (!ch) return { res: res, solved: null };
  let ans = null;
  try { ans = powSha1Solve(ch.seed, ch.comparisonByteIndex, "b00b", 1000000); } catch (e) { ans = null; }
  if (!ans || typeof ans.counter !== "string") return { res: res, solved: null };
  const host = hostOf(url);
  if (!host) return { res: res, solved: null };
  let applied = false;
  try { applied = applyCookies(host, { c_token: ans.counter, c_time: String(ans.seconds) }); } catch (e) { applied = false; }
  if (!applied) return { res: res, solved: null };
  const replay = await fetchSafe(url);
  return { res: replay, solved: { host: host, cookie: "c_token=" + ans.counter + "; c_time=" + ans.seconds } };
}

// --- Search parsing ---

function parseCard(card, pageUrl) {
  const sourceRef = normalize(attr(card, "id"));
  if (!sourceRef || /[\s:]/.test(sourceRef)) return null;
  const sourceUrl = absolutize(attr(card, "href"), pageUrl);
  if (!sourceUrl || !String(sourceUrl).trim()) return null;
  const titleEls = queryAll(card, "div[slot=title]");
  const title = titleEls.length > 0 ? normalize(text(titleEls[0])) : "";
  if (!title) return null;

  const item = {
    sourceRef: sourceRef,
    sourceUrl: sourceUrl,
    title: title,
    mediaType: "ebook",
    hashType: "NONE",
  };
  const authorEls = queryAll(card, "div[slot=author]");
  setOptional(item, "author", authorEls.length > 0 ? optional(text(authorEls[0])) : null);
  const imgs = queryAll(card, "img");
  if (imgs.length > 0) {
    const rawCover = attr(imgs[0], "data-src");
    if (rawCover != null && String(rawCover).trim() !== "") {
      const cover = absolutize(rawCover, pageUrl);
      if (cover) item.coverUrl = cover;
    }
  }
  setOptional(item, "language", optional(attr(card, "language")));
  const year = parseYear(attr(card, "year") || "");
  if (year != null) item.year = year;
  const format = assetFormat(attr(card, "extension") || "");
  if (format != null) item.format = format;
  const sizeBytes = parseSizeBytes(attr(card, "filesize") || "");
  if (sizeBytes != null) item.sizeBytes = sizeBytes;
  return item;
}

function parseSearchPage(body, pageUrl) {
  const doc = parseHtml(stripBom(body));
  if (queryAll(doc, "#searchResultBox").length === 0) {
    const titles = queryAll(doc, "title");
    const titleText = titles.length > 0 ? normalize(text(titles[0])).toLowerCase() : "";
    if (titleText.includes(": search on z-library")) return { kind: "unparsed" };
    return { kind: "fail", message: "Page is not a Z-Library search page" };
  }
  const cards = queryAll(doc, "z-bookcard");
  if (cards.length === 0) return { kind: "empty" };
  const items = [];
  for (const card of cards) {
    try {
      const item = parseCard(card, pageUrl);
      if (item) items.push(item);
    } catch (e) { /* skip unreadable card */ }
  }
  if (items.length === 0) return { kind: "unparsed" };
  return { kind: "results", items: items };
}

async function search(req) {
  let lastBlocked = null;
  let lastRateLimited = null;
  let lastError = null;
  let lastRefused = null;
  const queryText = String(req.query || "");
  const page = req.page != null ? Number(req.page) : 1;
  for (const host of ZLIBRARY_HOSTS) {
    let url = "https://" + host + "/s/" + encodeURIComponent(queryText);
    if (page > 1) url += "?page=" + page;
    const outcome = await fetchWithChallenge(url);
    const res = outcome.res;
    if (!isBridgeSuccess(res)) {
      if (res != null && typeof res === "object" && "challenge" in res) lastBlocked = res;
      else if (res != null && typeof res === "object" && "rateLimited" in res) lastRateLimited = res;
      else if (res != null && typeof res === "object" && "refused" in res) lastRefused = res;
      else if (res != null && typeof res === "object" && "error" in res) lastError = res;
      else if (res != null && typeof res === "object" && res.outcome === "error") lastError = res;
      else lastError = { outcome: "error", message: "fetch failed" };
      continue;
    }
    let parsed;
    try {
      parsed = parseSearchPage(res.body, url);
    } catch (e) {
      lastError = { outcome: "error", message: String((e && e.message) || "Z-Library search parse failed") };
      continue;
    }
    if (parsed.kind === "results") return parsed.items;
    if (parsed.kind === "empty") return [];
    if (parsed.kind === "unparsed") return { outcome: "degraded", message: "Z-Library search page yielded no readable cards" };
    lastError = { outcome: "error", message: parsed.message || "Z-Library search parse failed" };
  }
  if (lastBlocked) return lastBlocked;
  if (lastRateLimited) return lastRateLimited;
  if (lastError) return lastError;
  if (lastRefused) return lastRefused;
  return { outcome: "refused", reason: "no Z-Library mirrors available" };
}

// --- Detail / download parsing ---

function bookId(doc, pageUrl) {
  const els = queryAll(doc, "div.cardBooks[data-book_id]");
  if (els.length > 0) {
    const fromPage = normalize(attr(els[0], "data-book_id"));
    if (fromPage) return fromPage;
  }
  const m = /\/book\/([^/?#]+)/.exec(String(pageUrl || ""));
  return m ? m[1] : null;
}

function propertyValue(doc, cls) {
  const els = queryAll(doc, "." + cls + " .property_value");
  if (els.length === 0) return null;
  const value = normalize(text(els[0]));
  return value ? value : null;
}

function parseDetail(body, pageUrl) {
  const doc = parseHtml(stripBom(body));
  if (queryAll(doc, "div.bookDetailsBox").length === 0) return null;
  const titleEls = queryAll(doc, "h1.book-title");
  if (titleEls.length === 0) return null;
  const title = normalize(text(titleEls[0]));
  if (!title) return null;
  const id = bookId(doc, pageUrl);
  if (!id) return null;

  const fileValue = propertyValue(doc, "property__file") || "";
  const comma = fileValue.indexOf(",");
  const extension = comma >= 0 ? fileValue.slice(0, comma) : fileValue;
  const sizeText = comma >= 0 ? fileValue.slice(comma + 1) : "";

  const authorEls = queryAll(doc, "div.cardBooks i a");
  const descEls = queryAll(doc, "#bookDescriptionBox");
  let coverUrl = null;
  const coverEls = queryAll(doc, "z-cover img");
  if (coverEls.length > 0) {
    const raw = attr(coverEls[0], "src");
    if (raw != null && String(raw).trim() !== "") coverUrl = absolutize(raw, pageUrl);
  }

  return {
    bookId: id,
    title: title,
    author: authorEls.length > 0 ? optional(text(authorEls[0])) : null,
    description: descEls.length > 0 ? optional(text(descEls[0])) : null,
    coverUrl: coverUrl,
    language: optional(propertyValue(doc, "property_language")),
    year: parseYear(propertyValue(doc, "property_year") || ""),
    publisher: optional(propertyValue(doc, "property_publisher")),
    format: assetFormat(extension),
    sizeBytes: parseSizeBytes(sizeText),
  };
}

function authorityHasUserInfo(link) {
  let afterScheme;
  if (link.startsWith("//")) afterScheme = link.slice(2);
  else {
    const m = SCHEME_RE.exec(link);
    if (!m) return false;
    afterScheme = link.slice(m[0].length);
  }
  const authority = /^[^/?#]*/.exec(afterScheme)[0];
  return authority.includes("@");
}

function fileLink(element, attributeName, pageUrl) {
  const raw = String(attr(element, attributeName) || "").trim();
  if (!raw) return null;
  if (authorityHasUserInfo(raw)) return raw.startsWith("//") ? "https:" + raw : raw;
  return absolutize(raw, pageUrl) || null;
}

function parseFileLink(body, pageUrl, wantedRaw) {
  const wanted = String(wantedRaw || "").trim();
  if (!wanted) return null;
  const doc = parseHtml(stripBom(body));
  for (const card of queryAll(doc, "z-bookcard")) {
    if (normalize(attr(card, "id")) === wanted && attr(card, "download") != null) {
      const link = fileLink(card, "download", pageUrl);
      if (link) return link;
      break;
    }
  }
  if (bookId(doc, pageUrl) !== wanted) return null;
  const anchors = queryAll(doc, "a.addDownloadedBook[href]");
  if (anchors.length === 0) return null;
  return fileLink(anchors[0], "href", pageUrl);
}

async function detail(req) {
  const outcome = await fetchWithChallenge(req.sourceUrl);
  const res = outcome.res;
  if (!isBridgeSuccess(res)) return res;
  let parsed = null;
  try { parsed = parseDetail(res.body, req.sourceUrl); } catch (e) { parsed = null; }
  if (!parsed) return { outcome: "refused", reason: "page is not a Z-Library book page" };
  const item = {
    sourceRef: parsed.bookId,
    sourceUrl: req.sourceUrl,
    title: parsed.title,
    mediaType: "ebook",
    hashType: "NONE",
  };
  setOptional(item, "author", parsed.author);
  setOptional(item, "description", parsed.description);
  setOptional(item, "coverUrl", parsed.coverUrl);
  setOptional(item, "language", parsed.language);
  setOptional(item, "publisher", parsed.publisher);
  if (parsed.year != null) item.year = parsed.year;
  if (parsed.format != null) item.format = parsed.format;
  if (parsed.sizeBytes != null) item.sizeBytes = parsed.sizeBytes;
  return item;
}

async function resolveDownload(req) {
  const wanted = String(req.sourceRef || "").trim();
  if (!wanted) return { outcome: "refused", reason: "no download link" };
  const outcome = await fetchWithChallenge(req.sourceUrl);
  const res = outcome.res;
  if (!isBridgeSuccess(res)) return res;
  let link = null;
  try { link = parseFileLink(res.body, req.sourceUrl, wanted); } catch (e) { link = null; }
  if (!link) return { outcome: "refused", reason: "no download link" };
  const result = { url: link };
  if (outcome.solved) {
    const linkHost = hostOf(link);
    if (linkHost && linkHost.toLowerCase() === String(outcome.solved.host).toLowerCase()) {
      result.headers = { Cookie: outcome.solved.cookie };
    }
  }
  return result;
}