// LibGen JS source: port of LibGenParser.kt and LibGenSourceAdapter.kt behaviour
// against the host bridge (fetch, parseHtml, queryAll, text, attr, html).

const LIBGEN_HOSTS = ["libgen.bz", "libgen.gl", "libgen.la", "libgen.vg", "libgen.li", "libgen.is"];

const MD5_RE = /^[0-9a-f]{32}$/i;
const MD5_IN_TEXT_RE = /[0-9a-fA-F]{32}/;
const YEAR_RE = /^(\d{4})(?:\D|$)/;
const YEAR_ONLY_RE = /^\d{4}(?:[-–/][A-Za-z]+)?$/;
const ISBN_ONLY_RE = /^[\d\s\-–;,.]+$/;
const LINE_BREAK_RE = /<br\s*\/?>/i;
const EXACT_BYTES_RE = /\(([\d\s]+)\s*(?:bytes?|b)\)/i;
const SIZE_RE = /^([\d]+(?:[.,]\d+)?)\s*([kmgt]?b)$/i;
const MD5_URL_RES = [
  /[?&]md5=([0-9a-fA-F]{32})/,
  /\/md5\/([0-9a-fA-F]{32})/,
  /\/main\/([0-9a-fA-F]{32})/,
  /\/edit\/([0-9a-fA-F]{32})/,
];

function normalize(value) {
  return String(value == null ? "" : value).replace(/\u00a0/g, " ").trim().replace(/\s+/g, " ");
}

function stripBom(htmlText) {
  return String(htmlText == null ? "" : htmlText).replace(/^\uFEFF/, "");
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

function pathOf(absUrl) {
  const page = parsePageUrl(absUrl);
  return page ? page.path : String(absUrl || "");
}

function queryParam(url, name) {
  const m = new RegExp("[?&]" + name + "=([^&#]*)").exec(String(url || ""));
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
}

function parseYear(textValue) {
  const m = YEAR_RE.exec(normalize(textValue));
  if (!m) return null;
  const year = parseInt(m[1], 10);
  return year >= 1 && year <= 9999 ? year : null;
}

function parseExactSizeBytes(textValue) {
  const m = EXACT_BYTES_RE.exec(normalize(textValue));
  if (!m) return null;
  const n = parseInt(m[1].replace(/\s+/g, ""), 10);
  return Number.isNaN(n) ? null : n;
}

function parseSizeBytes(textValue) {
  const exact = parseExactSizeBytes(textValue);
  if (exact != null) return exact;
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

function extractMd5(hrefs) {
  for (const href of hrefs) {
    if (!href) continue;
    for (const re of MD5_URL_RES) {
      const m = re.exec(String(href));
      if (m) return m[1].toLowerCase();
    }
  }
  return null;
}

function isTitleText(value) {
  const trimmed = normalize(value);
  if (!trimmed) return false;
  if (ISBN_ONLY_RE.test(trimmed)) return false;
  return !YEAR_ONLY_RE.test(trimmed);
}

// Anchor HTML before any <br>, read as text (mirrors anchorText in Kotlin).
function anchorText(anchor) {
  const outer = html(anchor) || "";
  const br = LINE_BREAK_RE.exec(outer);
  const fragment = br ? outer.slice(0, br.index) : outer;
  try {
    return normalize(text(parseHtml(fragment)));
  } catch (e) {
    return normalize(fragment.replace(/<[^>]*>/g, " "));
  }
}

function cellNorm(cells, index) {
  return index < cells.length ? normalize(text(cells[index])) : "";
}

function setOptional(item, key, value) {
  if (value != null && String(value).trim() !== "") item[key] = value;
}

function buildSearchItem(fields) {
  const item = {
    sourceRef: fields.md5,
    sourceUrl: fields.sourceUrl,
    title: fields.title,
    mediaType: "ebook",
    hashType: "MD5",
    hashValue: fields.md5,
  };
  setOptional(item, "author", fields.author);
  setOptional(item, "publisher", fields.publisher);
  setOptional(item, "language", fields.language);
  if (fields.year != null) item.year = fields.year;
  if (fields.format != null) item.format = fields.format;
  if (fields.sizeBytes != null) item.sizeBytes = fields.sizeBytes;
  return item;
}

function parseLiRow(row, pageUrl) {
  const cells = queryAll(row, "td");
  if (cells.length < 9) return null;
  const md5 = extractMd5(queryAll(row, "a[href]").map(function (a) { return attr(a, "href"); }));
  if (!md5) return null;
  let title = null;
  let sourceUrl = null;
  for (const anchor of queryAll(cells[0], "a[href]")) {
    const href = attr(anchor, "href") || "";
    const abs = absolutize(href, pageUrl);
    if (href.toLowerCase().includes("edition.php") && isTitleText(text(anchor)) && abs) {
      title = anchorText(anchor);
      sourceUrl = abs;
      break;
    }
  }
  if (!title) return null;
  return buildSearchItem({
    md5: md5, sourceUrl: sourceUrl, title: title,
    author: cellNorm(cells, 1) || null,
    publisher: cellNorm(cells, 2) || null,
    year: parseYear(cellNorm(cells, 3)),
    language: cellNorm(cells, 4) || null,
    sizeBytes: parseSizeBytes(cellNorm(cells, 6)),
    format: assetFormat(cellNorm(cells, 7)),
  });
}

function parseLegacyRow(row, pageUrl) {
  const cells = queryAll(row, "td");
  if (cells.length < 9) return null;
  const anchors = queryAll(cells[2], "a[href]");
  const md5 = extractMd5(anchors.map(function (a) { return attr(a, "href"); }));
  if (!md5) return null;
  let title = null;
  let sourceUrl = null;
  for (const anchor of anchors) {
    const href = attr(anchor, "href") || "";
    const abs = absolutize(href, pageUrl);
    if (href.toLowerCase().includes("book/index.php") && abs) {
      const candidate = anchorText(anchor);
      if (candidate) { title = candidate; sourceUrl = abs; break; }
    }
  }
  if (!title) return null;
  return buildSearchItem({
    md5: md5, sourceUrl: sourceUrl, title: title,
    author: cellNorm(cells, 1) || null,
    publisher: cellNorm(cells, 3) || null,
    year: parseYear(cellNorm(cells, 4)),
    language: cellNorm(cells, 6) || null,
    sizeBytes: parseSizeBytes(cellNorm(cells, 7)),
    format: assetFormat(cellNorm(cells, 8)),
  });
}

function isLibGenChrome(doc) {
  const titles = queryAll(doc, "title");
  for (const t of titles) {
    if (normalize(text(t)).toLowerCase().includes("library genesis")) return true;
  }
  for (const form of queryAll(doc, "form")) {
    const action = (attr(form, "action") || "").toLowerCase();
    if ((action.includes("search.php") || action.includes("index.php")) && queryAll(form, "input[name=req]").length > 0) return true;
  }
  return false;
}

function parseSearchPage(body, pageUrl) {
  const doc = parseHtml(stripBom(body));
  if (queryAll(doc, "table#tablelibgen").length > 0) {
    const items = [];
    for (const row of queryAll(doc, "table#tablelibgen tr")) {
      const item = parseLiRow(row, pageUrl);
      if (item) items.push(item);
    }
    if (items.length === 0) return { kind: "fail", message: "LibGen li results table had no parseable rows" };
    return { kind: "results", items: items };
  }
  if (queryAll(doc, "table.c").length > 0) {
    const rows = queryAll(doc, "table.c tr").slice(1);
    const items = [];
    for (const row of rows) {
      const item = parseLegacyRow(row, pageUrl);
      if (item) items.push(item);
    }
    if (items.length === 0) return { kind: "fail", message: "LibGen legacy results table had no parseable rows" };
    return { kind: "results", items: items };
  }
  if (isLibGenChrome(doc)) return { kind: "empty" };
  return { kind: "fail", message: "Page is not a LibGen search page" };
}

function detailMd5(doc, pageUrl) {
  const fromUrl = queryParam(pageUrl, "md5");
  if (fromUrl && MD5_RE.test(fromUrl.toLowerCase())) return fromUrl.toLowerCase();
  for (const row of queryAll(doc, "tr")) {
    const cells = queryAll(row, "th, td");
    if (cells.length >= 2 && normalize(text(cells[0])) === "MD5") {
      const m = MD5_IN_TEXT_RE.exec(text(cells[1]));
      if (m) return m[0].toLowerCase();
      break;
    }
  }
  return extractMd5(queryAll(doc, "a[href]").map(function (a) { return attr(a, "href"); }));
}

// A td whose normalized text is "Label:" takes the next td in document order;
// otherwise a p with a strong "Label:" prefix carries the value.
function detailValue(doc, label) {
  const expected = label + ":";
  const tds = queryAll(doc, "td");
  for (let i = 0; i < tds.length; i++) {
    if (normalize(text(tds[i])) === expected) {
      if (i + 1 < tds.length) {
        const value = normalize(text(tds[i + 1]));
        if (value) return value;
      }
      break;
    }
  }
  for (const paragraph of queryAll(doc, "p")) {
    const strongs = queryAll(paragraph, "strong");
    if (strongs.length > 0 && normalize(text(strongs[0])) === expected) {
      const raw = normalize(text(paragraph));
      const value = raw.startsWith(expected) ? normalize(raw.slice(expected.length)) : raw;
      return value ? value : null;
    }
  }
  return strongFallbackValue(doc, label);
}

// Kotlin's third detail branch: a strong "Label:" whose next sibling is a nobr value
// (the li detail page packs Size/Extension this way). The bridge has no sibling API,
// so read the value segment after the strong from the document HTML instead.
function segmentLabelValue(whole, label) {
  const expected = label + ":";
  const strongRe = /<strong[^>]*>(.*?)<\/strong>/gi;
  let match = null;
  while ((match = strongRe.exec(whole)) != null) {
    const inner = normalize(text(parseHtml(match[1])));
    if (inner !== expected) continue;
    const rest = whole.slice(strongRe.lastIndex);
    const cut = rest.search(/<strong[\s>]|<br[\s/>]|<\/td>|<\/tr>|<\/p>/i);
    const segment = cut >= 0 ? rest.slice(0, cut) : rest;
    const value = normalize(text(parseHtml(segment)));
    return value ? value : null;
  }
  return null;
}

function strongFallbackValue(doc, label) {
  let whole = "";
  try { whole = html(doc) || ""; } catch (e) { return null; }
  return segmentLabelValue(whole, label);
}

// The files-table row carrying md5Lower, or null. An edition page lists every file of the
// edition, so only that row describes the file the caller asked for; the first row is a
// different file with its own size and format.
function fileRowForMd5(doc, md5Lower) {
  if (!MD5_RE.test(md5Lower)) return null;
  for (const row of queryAll(doc, "table#tablelibgen tr")) {
    const hrefs = queryAll(row, "a[href]").map(function (a) { return attr(a, "href"); });
    if (extractMd5(hrefs) === md5Lower) return row;
  }
  return null;
}

function rowLabelValue(row, label) {
  let whole = "";
  try { whole = html(row) || ""; } catch (e) { return null; }
  return segmentLabelValue(whole, label);
}

function detailFileName(root) {
  const preferred = queryAll(root, "input#textarea-example");
  if (preferred.length > 0) {
    const value = normalize(attr(preferred[0], "value"));
    if (value) return value;
  }
  for (const input of queryAll(root, "input[value]")) {
    const value = attr(input, "value");
    if (value != null && value.trim() !== "" && value.includes(".")) return value.trim();
  }
  return null;
}

function detailCoverUrl(root, pageUrl) {
  for (const img of queryAll(root, "img[src]")) {
    const src = attr(img, "src") || "";
    if (src.toLowerCase().includes("covers/")) {
      const abs = absolutize(src, pageUrl);
      if (abs) return abs;
    }
  }
  return null;
}

function findDownloadLinkInDoc(doc, pageUrl, md5Lower) {
  if (!MD5_RE.test(md5Lower)) return null;
  for (const anchor of queryAll(doc, "a[href]")) {
    const abs = absolutize(attr(anchor, "href"), pageUrl);
    if (!abs) continue;
    const base = pathOf(abs).split("/").pop();
    if (base === "get.php") {
      const param = queryParam(abs, "md5");
      if (param != null && param.toLowerCase() === md5Lower) return abs;
    }
  }
  return null;
}

function findDownloadLink(body, pageUrl, md5Lower) {
  return findDownloadLinkInDoc(parseHtml(stripBom(body)), pageUrl, md5Lower);
}

function parseDetail(body, pageUrl, wantedMd5) {
  const doc = parseHtml(stripBom(body));
  const wanted = wantedMd5 != null && MD5_RE.test(String(wantedMd5)) ? String(wantedMd5).toLowerCase() : null;
  const row = wanted != null ? fileRowForMd5(doc, wanted) : null;
  // On a multi-file edition page with no row for the wanted md5, no size or format on the
  // page describes that file, so they stay null instead of borrowing the first row's.
  const editionPage = wanted != null && row == null && queryAll(doc, "table#tablelibgen").length > 0;
  const md5 = row != null ? wanted : (editionPage ? wanted : detailMd5(doc, pageUrl));
  if (!md5) return null;
  const title = detailValue(doc, "Title");
  if (!title) return null;
  const sizeText = row != null ? rowLabelValue(row, "Size") : (editionPage ? null : detailValue(doc, "Size"));
  const extensionText = row != null ? rowLabelValue(row, "Extension") : (editionPage ? null : detailValue(doc, "Extension"));
  return {
    md5: md5,
    title: title,
    author: detailValue(doc, "Author(s)"),
    publisher: detailValue(doc, "Publisher"),
    year: parseYear(detailValue(doc, "Year") || ""),
    language: detailValue(doc, "Language"),
    sizeBytes: sizeText != null ? parseSizeBytes(sizeText) : null,
    exactSizeBytes: sizeText != null ? parseExactSizeBytes(sizeText) : null,
    format: assetFormat(extensionText || ""),
    fileName: detailFileName(row != null ? row : doc),
    downloadUrl: findDownloadLinkInDoc(doc, pageUrl, md5),
    coverUrl: detailCoverUrl(row != null ? row : doc, pageUrl),
  };
}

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

async function search(req) {
  let lastBlocked = null;
  let lastRateLimited = null;
  let lastError = null;
  let lastRefused = null;
  const query = encodeURIComponent(String(req.query || "")).replace(/%20/g, "+");
  for (const host of LIBGEN_HOSTS) {
    let url = "https://" + host + "/index.php?req=" + query;
    if (req.page != null && Number(req.page) > 1) url += "&page=" + req.page;
    const res = await fetchSafe(url);
    if (!isBridgeSuccess(res)) {
      if (res != null && typeof res === "object" && "challenge" in res) lastBlocked = res;
      else if (res != null && typeof res === "object" && "rateLimited" in res) lastRateLimited = res;
      else if (res != null && typeof res === "object" && "refused" in res) lastRefused = res;
      else if (res != null && typeof res === "object" && "error" in res) lastError = res;
      else lastError = { outcome: "error", message: "fetch failed" };
      continue;
    }
    let page;
    try {
      page = parseSearchPage(res.body, url);
    } catch (e) {
      lastError = { outcome: "error", message: String((e && e.message) || "LibGen search parse failed") };
      continue;
    }
    if (page.kind === "results") return page.items;
    if (page.kind === "empty") return [];
    lastError = { outcome: "error", message: page.message || "LibGen search parse failed" };
  }
  if (lastBlocked) return lastBlocked;
  if (lastRateLimited) return lastRateLimited;
  if (lastError) return lastError;
  if (lastRefused) return lastRefused;
  return { outcome: "refused", reason: "no LibGen mirrors available" };
}

async function detail(req) {
  const res = await fetchSafe(req.sourceUrl);
  if (!isBridgeSuccess(res)) return res;
  let parsed = null;
  try {
    parsed = parseDetail(res.body, req.sourceUrl, req.sourceRef || req.hashValue);
  } catch (e) {
    parsed = null;
  }
  if (!parsed) return { outcome: "refused", reason: "page is not a LibGen detail page" };
  const item = {
    sourceRef: parsed.md5,
    sourceUrl: req.sourceUrl,
    title: parsed.title,
    mediaType: "ebook",
    hashType: "MD5",
    hashValue: parsed.md5,
  };
  setOptional(item, "author", parsed.author);
  setOptional(item, "publisher", parsed.publisher);
  setOptional(item, "language", parsed.language);
  setOptional(item, "coverUrl", parsed.coverUrl);
  if (parsed.year != null) item.year = parsed.year;
  if (parsed.format != null) item.format = parsed.format;
  if (parsed.sizeBytes != null) item.sizeBytes = parsed.sizeBytes;
  return item;
}

async function resolveDownload(req) {
  const rawRef = String(req.sourceRef || "");
  if (!MD5_RE.test(rawRef)) return { outcome: "refused", reason: "source reference is not an MD5" };
  const md5 = rawRef.toLowerCase();
  const res = await fetchSafe(req.sourceUrl);
  if (!isBridgeSuccess(res)) return res;
  let parsed = null;
  try { parsed = parseDetail(res.body, req.sourceUrl, md5); } catch (e) { parsed = null; }
  let link = parsed != null ? parsed.downloadUrl : null;
  if (!link) {
    try { link = findDownloadLink(res.body, req.sourceUrl, md5); } catch (e) { link = null; }
  }
  if (!link) {
    const page = parsePageUrl(req.sourceUrl);
    if (page) {
      const adsUrl = page.scheme + "://" + page.host + "/ads.php?md5=" + md5;
      const adsRes = await fetchSafe(adsUrl);
      if (isBridgeSuccess(adsRes)) {
        try { link = findDownloadLink(adsRes.body, adsUrl, md5); } catch (e) { link = null; }
      }
    }
  }
  if (!link) return { outcome: "refused", reason: "no direct download link" };
  const result = { url: link };
  if (parsed != null && parsed.fileName) result.fileName = parsed.fileName;
  if (parsed != null && parsed.exactSizeBytes != null) result.sizeBytes = parsed.exactSizeBytes;
  return result;
}
