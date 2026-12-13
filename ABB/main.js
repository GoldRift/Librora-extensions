// AudiobookBay JS source: port of AbbParser.kt and AbbSourceAdapter.kt behaviour
// against the host bridge (fetch, parseHtml, queryAll, text, attr, html).

const ABB_ALLOWED_HOSTS = ["audiobookbay.lu", "www.audiobookbay.lu"];
const ABB_DEFAULT_ORIGIN = "https://audiobookbay.lu";
const ABB_ASSET_FORMATS = ["EPUB", "PDF", "M4B", "MP3", "M4A", "FLAC", "OPUS", "OGG", "WAV", "AAC"];
const ABB_INFO_HASH_RE = /^[0-9a-f]{40}$/;
const ABB_BOOK_PATH_RE = /^\/(?:abss|audio-books)\/([A-Za-z0-9][A-Za-z0-9-]*)\/?$/;
const ABB_FORMAT_RE = /Format:\s*([^\s/]+)/i;
const ABB_LANGUAGE_RE = /Language:\s*([A-Za-z][A-Za-z '().\/-]*)/;
const ABB_SIZE_RE = /([0-9]+(?:[.,][0-9]+)?)\s*([kmgt])?b(?:ytes?|s)?/i;
const ABB_FILE_SIZE_LABEL = "File Size:";

function abbNormalize(value) {
  return String(value == null ? "" : value).replace(/\u00a0/g, " ").trim().replace(/\s+/g, " ");
}

function abbStripBom(htmlText) {
  return String(htmlText == null ? "" : htmlText).replace(/^\uFEFF/, "");
}

// Hand-rolled URL splitting: do not assume a global URL constructor exists.
function abbParseUrl(raw) {
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)((?:\?[^#]*)?)(#.*)?$/.exec(String(raw == null ? "" : raw).trim());
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), authority: m[2], path: m[3] || "", query: m[4] || "" };
}

function abbSplitAuthority(authority) {
  if (authority.indexOf("@") >= 0) return { userinfo: true, host: "", port: null };
  let host = authority;
  let port = null;
  const colon = authority.lastIndexOf(":");
  if (colon >= 0) {
    const portText = authority.slice(colon + 1);
    if (/^[0-9]+$/.test(portText)) {
      host = authority.slice(0, colon);
      port = parseInt(portText, 10);
    } else if (portText === "") {
      host = authority.slice(0, colon);
    } else {
      return { userinfo: false, host: "", port: -1 };
    }
  }
  return { userinfo: false, host: host.toLowerCase(), port: port };
}

function abbResolveDotSegments(path) {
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

function abbAbsolutize(href, pageUrl) {
  if (href == null) return null;
  const raw = String(href).trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) return raw;
  const page = abbParseUrl(pageUrl);
  if (!page) return raw;
  const origin = page.scheme + "://" + page.authority;
  if (raw.startsWith("//")) return page.scheme + ":" + raw;
  if (raw.startsWith("?")) return origin + (page.path || "/") + raw;
  if (raw.startsWith("#")) return origin + (page.path || "/") + page.query + raw;
  if (raw.startsWith("/")) return origin + raw;
  const dir = page.path.includes("/") ? page.path.slice(0, page.path.lastIndexOf("/") + 1) : "/";
  const q = raw.indexOf("?");
  const relPath = q >= 0 ? raw.slice(0, q) : raw;
  const suffix = q >= 0 ? raw.slice(q) : "";
  return origin + abbResolveDotSegments(dir + relPath) + suffix;
}

function abbDecodeEntities(value) {
  return String(value == null ? "" : value)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, function (_m, hex) { return String.fromCharCode(parseInt(hex, 16)); })
    .replace(/&#([0-9]+);/g, function (_m, dec) { return String.fromCharCode(parseInt(dec, 10)); });
}

// Emulates JSoup Element.ownText() (direct child text nodes only) from outerHtml():
// drop the outer tag, remove the contents of every child element, strip tags, decode entities.
function abbOwnText(handle) {
  let raw = "";
  try { raw = html(handle) || ""; } catch (e) { return ""; }
  raw = raw.replace(/^\s*<[^>]+>/, "").replace(/<\/[^>]+>\s*$/, "");
  raw = raw.replace(/<br\s*\/?>|<hr\s*\/?>/gi, " ");
  let previous = null;
  while (previous !== raw) {
    previous = raw;
    raw = raw.replace(/<([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>[\s\S]*?<\/\1\s*>/g, " ");
  }
  raw = raw.replace(/<[^>]*>/g, " ");
  return abbNormalize(abbDecodeEntities(raw));
}

// Validates settings.baseUrl like AbbHostPolicy.validateBaseUrl and reduces it to scheme://host.
// Returns { origin } or { refusedReason }.
function abbConfiguredOrigin() {
  const configured = String((settings && settings.baseUrl) || ABB_DEFAULT_ORIGIN).trim() || ABB_DEFAULT_ORIGIN;
  const parsed = abbParseUrl(configured);
  if (!parsed) return { refusedReason: "MALFORMED_URL" };
  const authority = abbSplitAuthority(parsed.authority);
  if (authority.userinfo) return { refusedReason: "USERINFO_PRESENT" };
  if (parsed.scheme !== "https") return { refusedReason: "NOT_HTTPS" };
  if (authority.port != null && authority.port !== 443) return { refusedReason: "NON_STANDARD_PORT" };
  if (!authority.host) return { refusedReason: "EMPTY_HOST" };
  if (ABB_ALLOWED_HOSTS.indexOf(authority.host) < 0) return { refusedReason: "HOST_NOT_ALLOWED" };
  return { origin: "https://" + authority.host };
}

function abbOriginRefusal() {
  const checked = abbConfiguredOrigin();
  if (checked.origin) return null;
  return { outcome: "refused", reason: "configured AudiobookBay base URL refused: " + checked.refusedReason };
}

function abbCanonicalBookUrl(rawUrl, origin) {
  const parsed = abbParseUrl(rawUrl);
  if (!parsed) return null;
  const authority = abbSplitAuthority(parsed.authority);
  if (authority.userinfo || !authority.host) return null;
  const standardPort = parsed.scheme === "https" ? 443 : parsed.scheme === "http" ? 80 : null;
  if (standardPort == null) return null;
  if (authority.port != null && authority.port !== standardPort) return null;
  if (ABB_ALLOWED_HOSTS.indexOf(authority.host) < 0) return null;
  const m = ABB_BOOK_PATH_RE.exec(parsed.path || "");
  if (!m) return null;
  return origin + "/abss/" + m[1].toLowerCase() + "/";
}

function abbSlugOf(url) {
  const parsed = abbParseUrl(url);
  if (!parsed) return null;
  const m = ABB_BOOK_PATH_RE.exec(parsed.path || "");
  return m ? m[1].toLowerCase() : null;
}

function abbAssetFormat(token) {
  const v = abbNormalize(token).toUpperCase();
  return ABB_ASSET_FORMATS.indexOf(v) >= 0 ? v : null;
}

function abbParseSizeBytes(textValue) {
  const m = ABB_SIZE_RE.exec(abbNormalize(textValue));
  if (!m) return null;
  const amount = parseFloat(String(m[1]).replace(",", "."));
  if (Number.isNaN(amount)) return null;
  const unit = (m[2] || "").toLowerCase();
  const mult = unit === "k" ? 1024 : unit === "m" ? 1024 * 1024 : unit === "g" ? 1024 * 1024 * 1024 : unit === "t" ? 1024 * 1024 * 1024 * 1024 : 1;
  return Math.trunc(amount * mult);
}

function abbSetOptional(item, key, value) {
  if (value != null && String(value).trim() !== "") item[key] = value;
}

function abbFirstText(docOrHandle, selector) {
  const els = queryAll(docOrHandle, selector);
  return els.length > 0 ? abbNormalize(text(els[0])) : "";
}

function abbLabelledCell(doc, label) {
  const tds = queryAll(doc, "td");
  for (let i = 0; i < tds.length; i++) {
    const cellText = abbNormalize(text(tds[i])).replace(/[: ]+$/, "").trim();
    if (cellText === label) {
      if (i + 1 < tds.length) {
        const value = abbNormalize(text(tds[i + 1]));
        return value ? value : null;
      }
      return null;
    }
  }
  return null;
}

function abbCardLanguage(card) {
  const infos = queryAll(card, "div.postInfo");
  if (infos.length === 0) return null;
  const m = ABB_LANGUAGE_RE.exec(abbOwnText(infos[0]));
  if (!m) return null;
  const value = m[1].trim();
  return value ? value : null;
}

function abbCardFormat(card) {
  const els = queryAll(card, "div.postContent");
  if (els.length === 0) return null;
  const m = ABB_FORMAT_RE.exec(abbNormalize(text(els[0])));
  return m ? abbAssetFormat(m[1]) : null;
}

function abbCardSizeBytes(card) {
  const els = queryAll(card, "div.postContent");
  if (els.length === 0) return null;
  const contentText = abbNormalize(text(els[0]));
  const label = contentText.toLowerCase().indexOf(ABB_FILE_SIZE_LABEL.toLowerCase());
  if (label < 0) return null;
  return abbParseSizeBytes(contentText.slice(label + ABB_FILE_SIZE_LABEL.length));
}

function abbParseCard(card, pageUrl, doc) {
  const anchors = queryAll(card, "div.postTitle h2 a[href]");
  let anchor = null;
  let href = null;
  for (const candidate of anchors) {
    const candidateHref = attr(candidate, "href");
    if (candidateHref != null) { anchor = candidate; href = candidateHref; break; }
  }
  if (!anchor) return null;
  const title = abbNormalize(text(anchor));
  if (!title) return null;
  const sourceUrl = abbAbsolutize(href, pageUrl);
  if (!sourceUrl || !String(sourceUrl).trim()) return null;
  const slug = abbSlugOf(sourceUrl);
  if (!slug) return null;
  let coverUrl = null;
  const imgs = queryAll(card, "div.postContent img[src]");
  if (imgs.length > 0) {
    const abs = abbAbsolutize(attr(imgs[0], "src"), pageUrl);
    coverUrl = abs && String(abs).trim() ? abs : null;
  }
  const item = {
    sourceRef: slug,
    sourceUrl: sourceUrl,
    title: title,
    mediaType: "audiobook",
    hashType: "NONE",
  };
  abbSetOptional(item, "language", abbCardLanguage(card));
  const format = abbCardFormat(card);
  if (format != null) item.format = format;
  const sizeBytes = abbCardSizeBytes(card);
  if (sizeBytes != null) item.sizeBytes = sizeBytes;
  abbSetOptional(item, "coverUrl", coverUrl);
  return item;
}

// Returns { detail } or { refusedReason }.
function abbParseDetail(body, pageUrl) {
  const doc = parseHtml(abbStripBom(body));
  let title = abbFirstText(doc, "h1[itemprop=name]");
  if (!title) title = abbFirstText(doc, "div.postTitle h1");
  if (!title) return { refusedReason: "AudiobookBay detail page has no title" };
  const hashText = abbLabelledCell(doc, "Info Hash");
  const infoHash = hashText ? hashText.trim().toLowerCase() : "";
  if (!ABB_INFO_HASH_RE.test(infoHash)) return { refusedReason: "AudiobookBay detail page has no info hash" };
  const authors = queryAll(doc, "span.author").map(function (el) { return abbNormalize(text(el)); }).filter(function (v) { return v !== ""; }).join(", ");
  let format = null;
  const formatSpans = queryAll(doc, "span.format[itemprop=encodingFormat]");
  if (formatSpans.length > 0) format = abbAssetFormat(text(formatSpans[0]));
  if (format == null) {
    const descs = queryAll(doc, "div.desc");
    if (descs.length > 0) {
      const m = ABB_FORMAT_RE.exec(abbNormalize(text(descs[0])));
      if (m) format = abbAssetFormat(m[1]);
    }
  }
  const sizeText = abbLabelledCell(doc, "Combined File Size");
  let coverUrl = null;
  const coverImgs = queryAll(doc, "img[itemprop=image]");
  if (coverImgs.length > 0) {
    const abs = abbAbsolutize(attr(coverImgs[0], "src"), pageUrl);
    coverUrl = abs && String(abs).trim() ? abs : null;
  }
  const detail = { title: title, infoHash: infoHash };
  if (authors) detail.author = authors;
  const language = abbFirstText(doc, "span[itemprop=inLanguage]");
  if (language) detail.language = language;
  if (format != null) detail.format = format;
  const sizeBytes = sizeText != null ? abbParseSizeBytes(sizeText) : null;
  if (sizeBytes != null) detail.sizeBytes = sizeBytes;
  if (coverUrl) detail.coverUrl = coverUrl;
  return { detail: detail };
}

// MagnetUri.btih(): URLEncoder (UTF-8) with "+" turned into "%20", i.e. strict percent-encoding
// where only [A-Za-z0-9.-*_] stay literal (space becomes %20, not +).
function abbMagnetEncode(title) {
  const value = String(title == null ? "" : title);
  let out = "";
  for (let i = 0; i < value.length; i++) {
    const cp = value.codePointAt(i);
    if (cp > 0xffff) i++;
    const isAlnum = (cp >= 0x30 && cp <= 0x39) || (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
    if (isAlnum || cp === 0x2d || cp === 0x2e || cp === 0x5f || cp === 0x2a) {
      out += String.fromCharCode(cp);
    } else {
      let bytes;
      if (cp < 0x80) bytes = [cp];
      else if (cp < 0x800) bytes = [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
      else if (cp < 0x10000) bytes = [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
      else bytes = [0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
      for (const b of bytes) out += "%" + b.toString(16).toUpperCase().padStart(2, "0");
    }
  }
  return out;
}

function abbBuildMagnet(infoHash, title) {
  const hash = String(infoHash == null ? "" : infoHash).trim().toLowerCase();
  if (!ABB_INFO_HASH_RE.test(hash)) return null;
  return "magnet:?xt=urn:btih:" + hash + "&dn=" + abbMagnetEncode(title);
}

function abbIsBridgeFailure(res) {
  return res != null && typeof res === "object" && ("challenge" in res || "rateLimited" in res || "refused" in res || "error" in res);
}

function abbIsBridgeSuccess(res) {
  return res != null && typeof res === "object" && typeof res.body === "string" && !abbIsBridgeFailure(res);
}

async function abbFetchSafe(url) {
  try {
    return await fetch(url);
  } catch (e) {
    return { outcome: "error", message: String((e && e.message) || e || "fetch failed") };
  }
}

async function search(req) {
  const refusal = abbOriginRefusal();
  if (refusal) return refusal;
  const origin = abbConfiguredOrigin().origin;
  const query = encodeURIComponent(String((req && req.query) || "")).replace(/%20/g, "+");
  const page = req && req.page != null ? Number(req.page) : 1;
  const url = page > 1 ? origin + "/page/" + page + "/?s=" + query : origin + "/?s=" + query;
  const res = await abbFetchSafe(url);
  if (!abbIsBridgeSuccess(res)) return res;
  try {
    const doc = parseHtml(abbStripBom(res.body));
    const cards = queryAll(doc, "div.post");
    if (cards.length === 0) {
      const hasMarker = queryAll(doc, "h3").some(function (el) { return abbNormalize(text(el)) === "Not Found"; });
      if (hasMarker) return [];
      return { outcome: "error", message: "Page is not an AudiobookBay search page" };
    }
    const items = [];
    for (const card of cards) {
      const item = abbParseCard(card, url, doc);
      if (item) items.push(item);
    }
    if (items.length === 0) return { outcome: "error", message: "AudiobookBay search cards had no usable item" };
    return items;
  } catch (e) {
    return { outcome: "error", message: String((e && e.message) || "AudiobookBay search parse failed") };
  }
}

async function detail(req) {
  const refusal = abbOriginRefusal();
  if (refusal) return refusal;
  const origin = abbConfiguredOrigin().origin;
  const canonical = abbCanonicalBookUrl(req && req.sourceUrl, origin);
  if (!canonical) return { outcome: "refused", reason: "page is not an AudiobookBay book page" };
  const res = await abbFetchSafe(canonical);
  if (!abbIsBridgeSuccess(res)) return res;
  let parsed;
  try {
    parsed = abbParseDetail(res.body, canonical);
  } catch (e) {
    return { outcome: "error", message: String((e && e.message) || "AudiobookBay detail parse failed") };
  }
  if (!parsed.detail) return { outcome: "refused", reason: parsed.refusedReason };
  const d = parsed.detail;
  const item = {
    sourceRef: d.infoHash,
    sourceUrl: canonical,
    title: d.title,
    mediaType: "audiobook",
    hashType: "BTIH",
    hashValue: d.infoHash,
  };
  abbSetOptional(item, "author", d.author);
  abbSetOptional(item, "language", d.language);
  abbSetOptional(item, "coverUrl", d.coverUrl);
  if (d.format != null) item.format = d.format;
  if (d.sizeBytes != null) item.sizeBytes = d.sizeBytes;
  return item;
}

async function resolveTorrent(req) {
  const refusal = abbOriginRefusal();
  if (refusal) return refusal;
  const origin = abbConfiguredOrigin().origin;
  const canonical = abbCanonicalBookUrl(req && req.sourceUrl, origin);
  if (!canonical) return { outcome: "refused", reason: "page is not an AudiobookBay book page" };
  const res = await abbFetchSafe(canonical);
  if (!abbIsBridgeSuccess(res)) return res;
  let parsed;
  try {
    parsed = abbParseDetail(res.body, canonical);
  } catch (e) {
    return { outcome: "error", message: String((e && e.message) || "AudiobookBay detail parse failed") };
  }
  if (!parsed.detail) return { outcome: "refused", reason: parsed.refusedReason };
  const d = parsed.detail;
  const sourceRef = String((req && req.sourceRef) || "").trim();
  if (/^[0-9a-f]{40}$/i.test(sourceRef) && sourceRef.toLowerCase() !== d.infoHash) {
    return { outcome: "refused", reason: "info hash does not match the AudiobookBay page" };
  }
  const magnet = abbBuildMagnet(d.infoHash, d.title);
  if (!magnet) return { outcome: "refused", reason: "AudiobookBay page has a malformed info hash" };
  return { infoHash: d.infoHash, magnetUri: magnet };
}