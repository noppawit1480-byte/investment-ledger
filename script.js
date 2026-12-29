"use strict";

/* =========================================================
   CONFIG — แก้ตรงนี้ถ้าเปลี่ยนไฟล์ Google Sheet หรือชื่อแท็บ
   SHEET_ID คือส่วนกลางของลิงก์ชีต:
   https://docs.google.com/spreadsheets/d/<SHEET_ID>/edit
   ========================================================= */
const CONFIG = {
  SHEET_ID: "1JjmgDJai3-o-MZDr9uupDhVeL8j2sKpPkKZZpN4mZ04",
  TAB_PORTFOLIO: "พอร์ต",
  TAB_LEDGER: "บันทึก",
  TAB_VALUATION: "ประเมินมูลค่า",
  REFRESH_MS: 5 * 60 * 1000, // ดึงข้อมูลใหม่อัตโนมัติทุก 5 นาที
  // URL ของ Apps Script Web App (Code.gs) สำหรับเพิ่ม/แก้ไข/ลบ ข้อมูล
  // เว้นว่างได้ แล้วไปวางในหน้าเว็บแทน (ปุ่มดินสอ → ตั้งค่าการเชื่อมต่อ) ซึ่งจะจำไว้เฉพาะเครื่องนั้น
  API_URL: "",
};

const SHEET_URL = `https://docs.google.com/spreadsheets/d/${CONFIG.SHEET_ID}/edit`;
const CACHE_KEY = "ledger-cache-v3";
const PREF_KEY = "ledger-prefs-v2";
const EDIT_STORE = "ledger-edit-v1";
const VIEWS = ["overview", "holdings", "valuation", "ledger"];
const MASK = "••••••";
const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/i;

// สีประจำกลุ่ม — CSS ใช้ค่าเดียวกันผ่านตัวแปร --c ที่ JS ใส่ให้ จึงไม่มีทางสีไม่ตรงกัน
const GROUP_ORDER = ["เติบโต", "ปันผล", "หุ้นรายตัว", "ทอง"];
const GROUP_COLOR = { "เติบโต": "#3E8BDB", "ปันผล": "#37D6C4", "หุ้นรายตัว": "#A78BFA", "ทอง": "#F0B94C" };
const EXTRA_COLORS = ["#F472B6", "#FB923C", "#4ADE80", "#94A3B8"];

// โดเมนของบริษัท/ผู้ออกกองทุน ใช้หาโลโก้ (เพิ่มเองได้ หรือใส่ในคอลัมน์ "โลโก้" ของแท็บพอร์ต)
const LOGO_DOMAINS = {
  VOO: "vanguard.com", VT: "vanguard.com", VTI: "vanguard.com",
  QQQ: "invesco.com", QQQM: "invesco.com",
  QQQI: "neosfunds.com", SPYI: "neosfunds.com", IAUI: "neosfunds.com", XQQI: "neosfunds.com",
  JEPQ: "jpmorgan.com", JEPI: "jpmorgan.com",
  SPY: "ssga.com", GLDM: "ssga.com", GLD: "ssga.com",
  IAU: "ishares.com", SGOV: "ishares.com", XPAY: "roundhillinvestments.com",
  NVDA: "nvidia.com", AMZN: "amazon.com", GOOGL: "google.com", GOOG: "google.com",
  META: "meta.com", ASML: "asml.com", MU: "micron.com", SPCX: "spacex.com",
  AAPL: "apple.com", MSFT: "microsoft.com", TSLA: "tesla.com", TSM: "tsmc.com",
  AMD: "amd.com", INTC: "intel.com", DELL: "dell.com", AVGO: "broadcom.com",
  NFLX: "netflix.com", PLTR: "palantir.com", COST: "costco.com",
};

const state = {
  data: null,
  updatedAt: null,
  stale: false,
  loading: false,
  view: "overview",
  cur: "USD",
  hide: false,
  edit: false,
  group: "all",
  search: "",
  sort: "value",
  openTicker: null,
  ledgerSearch: "",
};

const $ = (id) => document.getElementById(id);
const els = {
  updatedAt: $("updatedAt"),
  updatedText: $("updatedText"),
  currencySeg: $("currencySeg"),
  refreshBtn: $("refreshBtn"),
  privacyBtn: $("privacyBtn"),
  editBtn: $("editBtn"),
  editBar: $("editBar"),
  banner: $("banner"),
  heroCard: $("heroCard"),
  goalCard: $("goalCard"),
  nextCard: $("nextCard"),
  divCard: $("divCard"),
  allocCard: $("allocCard"),
  allocChart: $("allocChart"),
  donutCenter: $("donutCenter"),
  allocLegend: $("allocLegend"),
  moversCard: $("moversCard"),
  groupTabs: $("groupTabs"),
  searchInput: $("searchInput"),
  sortSelect: $("sortSelect"),
  listCount: $("listCount"),
  assetList: $("assetList"),
  emptyState: $("emptyState"),
  valAssumptions: $("valAssumptions"),
  valGrid: $("valGrid"),
  ledgerSummary: $("ledgerSummary"),
  ledgerSearch: $("ledgerSearch"),
  ledgerList: $("ledgerList"),
  ledgerEmpty: $("ledgerEmpty"),
  sheetLink: $("sheetLink"),
  dlg: $("dlg"),
  dlgForm: $("dlgForm"),
  dlgTitle: $("dlgTitle"),
  dlgBody: $("dlgBody"),
  dlgError: $("dlgError"),
  dlgSubmit: $("dlgSubmit"),
  toast: $("toast"),
};

/* =========================================================
   FORMATTING HELPERS
   รูปแบบเงิน: ตัวเลขตามด้วยรหัสสกุลเงิน เช่น "1,952.89 USD" (ไม่ใช้ $ หรือ ฿)
   ========================================================= */
const isNum = (n) => n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n));

function fmtNum(n, dp = 2) {
  if (!isNum(n)) return "–";
  return Number(n).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
function formatMoney(n, cur, dp = 2) {
  if (!isNum(n)) return "–";
  return `${fmtNum(n, dp)} ${cur}`;
}
function formatSignedMoney(n, cur, dp = 2) {
  if (!isNum(n)) return "–";
  const sign = n > 0 ? "+" : n < 0 ? "-" : "";
  return sign + formatMoney(Math.abs(n), cur, dp);
}
function formatPct(ratio, dp = 1) {
  if (!isNum(ratio)) return "–";
  return `${fmtNum(ratio * 100, dp)}%`;
}
function formatSignedPct(ratio, dp = 2) {
  if (!isNum(ratio)) return "–";
  const sign = ratio > 0 ? "+" : ratio < 0 ? "-" : "";
  return `${sign}${fmtNum(Math.abs(ratio) * 100, dp)}%`;
}
function fmtShares(n) {
  if (!isNum(n)) return "–";
  return Number(n).toLocaleString("en-US", { maximumFractionDigits: 4 });
}
function fmtMultiple(n) {
  return isNum(n) ? `${fmtNum(n, 1)}x` : "–";
}
// ลูกศรบอกทิศทางแล้ว จึงแสดงเปอร์เซ็นต์แบบไม่มีเครื่องหมาย เหมือนแอป Dime (↘ 8.00%)
function pctArrow(ratio, dp = 2) {
  if (!isNum(ratio)) return "–";
  return `${arrow(ratio)} ${fmtNum(Math.abs(ratio) * 100, dp)}%`;
}
const arrow = (n) => (n > 0 ? "↗" : n < 0 ? "↘" : "→");
const tone = (n) => (!isNum(n) || n === 0 ? "is-flat" : n > 0 ? "is-gain" : "is-loss");
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ซ่อนตัวเลข: ใช้กับยอดเงินและจำนวนหุ้นของเรา (เปอร์เซ็นต์และราคาตลาดยังแสดงตามปกติ)
const priv = (str) => (state.hide ? MASK : str);
const privMoney = (n, cur, dp) => priv(formatMoney(n, cur, dp));
const privShares = (n) => priv(fmtShares(n));

// แยกตัวเลขใหญ่เป็นส่วนจำนวนเต็ม/ทศนิยม เพื่อจัดขนาดตัวอักษรต่างกันในการ์ด hero
function splitBigNumber(n) {
  const num = Number(n) || 0;
  const parts = Math.abs(num).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).split(".");
  return { sign: num < 0 ? "-" : "", int: parts[0], dec: "." + parts[1] };
}
function thaiDateTime(d) {
  const months = ["ม.ค.", "ก.พ.", "มี.ค.", "เม.ย.", "พ.ค.", "มิ.ย.", "ก.ค.", "ส.ค.", "ก.ย.", "ต.ค.", "พ.ย.", "ธ.ค."];
  const beYear = (d.getFullYear() + 543) % 100;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${months[d.getMonth()]} ${beYear} · ${hh}:${mm} น.`;
}
function initials(ticker) {
  const clean = String(ticker || "").replace(/[^A-Za-z0-9ก-๙]/g, "");
  return (clean.slice(0, 2) || "?").toUpperCase();
}
function escapeHtml(str) {
  return String(str === null || str === undefined ? "" : str).replace(/[&<>"']/g, (ch) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]
  ));
}
function colorOf(group) {
  if (GROUP_COLOR[group]) return GROUP_COLOR[group];
  const extras = state.data ? state.data.groups.map((g) => g.name).filter((n) => !GROUP_COLOR[n]) : [];
  return EXTRA_COLORS[Math.max(0, extras.indexOf(group)) % EXTRA_COLORS.length];
}
function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// แสดงเงินตามสกุลที่เลือก (USD เป็นหลัก หรือ THB) พร้อมค่าเทียบเท่าอีกสกุลเป็นข้อความเล็ก
function fxRate() {
  return state.data && isNum(state.data.rate) && state.data.rate > 0 ? state.data.rate : null;
}
function showTHB() {
  return state.cur === "THB" && fxRate() !== null;
}
function money(usd, dp = 2) {
  const r = fxRate();
  if (!isNum(usd)) return { main: "–", hint: "" };
  if (state.hide) return { main: MASK, hint: "" };
  if (showTHB()) return { main: formatMoney(usd * r, "THB", dp), hint: `≈ ${formatMoney(usd, "USD", dp)}` };
  return { main: formatMoney(usd, "USD", dp), hint: r ? `≈ ${formatMoney(usd * r, "THB", dp)}` : "" };
}
function signedMoney(usd, dp = 2) {
  if (state.hide) return MASK;
  return showTHB() ? formatSignedMoney(usd * fxRate(), "THB", dp) : formatSignedMoney(usd, "USD", dp);
}

/* =========================================================
   LOGOS — ลองหลายแหล่งตามลำดับ ถ้าไม่เจอเลยใช้ตัวอักษรย่อแทน
   ========================================================= */
const logoState = new Map(); // ticker → index ของแหล่งที่กำลังใช้ / ใช้ได้

function logoField(ticker) {
  const h = state.data && state.data.holdings.find((x) => x.ticker === ticker);
  return h ? h.logo : "";
}
function logoSources(ticker) {
  const t = String(ticker || "").toUpperCase();
  const custom = String(logoField(t) || "").trim();
  const list = [];
  let domain = LOGO_DOMAINS[t] || "";
  if (custom) {
    if (/^https?:\/\//i.test(custom)) list.push(custom);
    else domain = custom.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "");
  }
  if (domain) list.push(`https://cdn.tickerlogos.com/${encodeURIComponent(domain)}`);
  if (TICKER_RE.test(t)) list.push(`https://financialmodelingprep.com/image-stock/${encodeURIComponent(t)}.png`);
  if (domain) list.push(`https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=128`);
  return [...new Set(list)];
}
function avatar(ticker, group, small) {
  const srcs = logoSources(ticker);
  const st = logoState.get(ticker) || { i: 0, ok: false };
  const color = colorOf(group);
  const cls = `asset-avatar${small ? " asset-avatar--sm" : ""}${st.ok ? " has-logo" : ""}`;
  const img = st.i < srcs.length
    ? `<img class="logo-img" src="${escapeHtml(srcs[st.i])}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-ticker="${escapeHtml(ticker)}" data-i="${st.i}">`
    : "";
  return `<span class="${cls}" style="--c:${color}" aria-hidden="true"><span class="asset-avatar__txt">${escapeHtml(initials(ticker))}</span>${img}</span>`;
}
function nextLogo(img) {
  const t = img.dataset.ticker;
  const srcs = logoSources(t);
  const next = Number(img.dataset.i) + 1;
  logoState.set(t, { i: next, ok: false });
  if (next < srcs.length) {
    img.dataset.i = String(next);
    img.src = srcs[next];
  } else {
    img.remove();
  }
}
document.addEventListener("error", (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains("logo-img")) nextLogo(img);
}, true);
document.addEventListener("load", (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains("logo-img")) return;
  if (img.naturalWidth < 8) { nextLogo(img); return; } // บางบริการส่งรูป 1px กลับมาเมื่อหาไม่เจอ
  logoState.set(img.dataset.ticker, { i: Number(img.dataset.i), ok: true });
  if (img.parentElement) img.parentElement.classList.add("has-logo");
}, true);

/* =========================================================
   GOOGLE SHEETS (gviz) READER
   อ่านชีตตรงจากเบราว์เซอร์ ไม่ต้องมี Apps Script / API key
   เงื่อนไข: ชีตต้องแชร์แบบ "Anyone with the link → Viewer"
   ข้อควรรู้: gviz ตัดแถวว่างทิ้ง จึงห้ามใช้ "แถวว่าง" เป็นจุดสิ้นสุดตาราง
   ========================================================= */
class SheetError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // "access" | "query" | "schema"
  }
}

async function gviz(sheet, { range, query, headers }) {
  const params = new URLSearchParams({ tqx: "out:json", sheet, headers: String(headers) });
  if (range) params.set("range", range);
  if (query) params.set("tq", query);
  const url = `https://docs.google.com/spreadsheets/d/${CONFIG.SHEET_ID}/gviz/tq?${params}`;

  let res;
  try {
    res = await fetch(url, { cache: "no-store" });
  } catch (err) {
    // ชีตที่ไม่ได้แชร์จะ redirect ไปหน้า login ของ Google ซึ่งเบราว์เซอร์บล็อก (CORS) → มาตกที่นี่
    throw new SheetError("access", "เชื่อมต่อ Google Sheets ไม่ได้");
  }
  if (!res.ok) throw new SheetError("access", `Google Sheets ตอบกลับ HTTP ${res.status}`);

  const text = await res.text();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (!text.includes("setResponse") || start < 0 || end < start) {
    throw new SheetError("access", "ชีตยังไม่ได้เปิดให้ดูผ่านลิงก์");
  }
  const json = JSON.parse(text.slice(start, end + 1));
  if (json.status === "error") {
    const detail = (json.errors || []).map((e) => e.detailed_message || e.message).join(" ");
    throw new SheetError("query", `อ่านแท็บ "${sheet}" ไม่ได้: ${detail}`);
  }
  return json.table;
}

function rowsOf(table) {
  return (table.rows || []).map((r) => (r.c || []).map((c) => (c ? { v: c.v, f: c.f } : null)));
}
function cellText(c) {
  if (!c) return "";
  // วันที่จาก gviz มี v เป็น "Date(2026,10,20)" ให้ใช้ค่าที่จัดรูปแบบแล้ว (f) แทน
  if (typeof c.v === "string" && c.v.startsWith("Date(") && c.f) return String(c.f).trim();
  if (typeof c.v === "string") return c.v.trim();
  if (c.f !== null && c.f !== undefined) return String(c.f).trim();
  return c.v === null || c.v === undefined ? "" : String(c.v).trim();
}
function cellNum(c) {
  if (!c) return null;
  if (typeof c.v === "number" && Number.isFinite(c.v)) return c.v;
  const raw = String(c.f !== null && c.f !== undefined ? c.f : c.v === null || c.v === undefined ? "" : c.v);
  const s = raw.replace(/,/g, "").replace(/USD|THB|x$/gi, "").trim();
  if (!s) return null;
  const n = parseFloat(s);
  if (!Number.isFinite(n)) return null;
  return s.endsWith("%") ? n / 100 : n;
}
// gviz ส่งวันที่มาเป็นสตริง "Date(2026,10,25)" (เดือนเริ่มที่ 0)
function cellDate(c) {
  if (!c || typeof c.v !== "string") return null;
  const m = c.v.match(/^Date\((\d+),(\d+),(\d+)/);
  return m ? new Date(Number(m[1]), Number(m[2]), Number(m[3])).getTime() : null;
}
function isoFromMs(ms) {
  if (!ms) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();

// จับคู่คอลัมน์จากชื่อหัวตาราง (ทนต่อการสลับลำดับคอลัมน์ในชีต)
// ถ้า gviz ไม่ส่งหัวตารางมาเลย จะใช้ตำแหน่งคอลัมน์ตั้งต้นแทน
function mapColumns(table, spec, tabName) {
  const labels = (table.cols || []).map((c) => norm(c.label));
  const noLabels = labels.every((l) => !l);
  const map = {};
  const missing = [];
  Object.entries(spec).forEach(([key, def]) => {
    let idx = -1;
    if (!noLabels) {
      for (const name of def.names) {
        idx = labels.indexOf(norm(name));
        if (idx >= 0) break;
      }
      if (idx < 0) {
        for (const name of def.names) {
          idx = labels.findIndex((l) => l.startsWith(norm(name)));
          if (idx >= 0) break;
        }
      }
    } else {
      idx = def.idx;
    }
    map[key] = idx;
    if (idx < 0 && def.required) missing.push(def.names[0]);
  });
  if (missing.length) {
    throw new SheetError("schema", `แท็บ "${tabName}" ไม่มีคอลัมน์: ${missing.join(", ")}`);
  }
  return map;
}
const pick = (row, idx) => (idx >= 0 ? row[idx] : null);

/* ---------- แท็บ พอร์ต ---------- */
const HOLDING_COLS = {
  ticker: { names: ["Ticker"], idx: 0, required: true },
  group: { names: ["กลุ่ม"], idx: 1 },
  targetW: { names: ["สัดส่วนเป้าหมาย"], idx: 2 },
  targetTHB: { names: ["เงินเป้าหมาย"], idx: 3 },
  investedTHB: { names: ["ลงทุนแล้ว"], idx: 4 },
  remainingTHB: { names: ["เหลือถึงเป้า"], idx: 5 },
  progress: { names: ["ความคืบหน้า"], idx: 6 },
  shares: { names: ["จำนวนหุ้น"], idx: 7 },
  price: { names: ["ราคาล่าสุด"], idx: 8 },
  valueUSD: { names: ["มูลค่าตลาด (USD)"], idx: 9, required: true },
  valueTHB: { names: ["มูลค่าตลาด (บาท)"], idx: 10 },
  costUSD: { names: ["ต้นทุน (USD)", "ต้นทุน"], idx: 11, required: true },
  plUSD: { names: ["กำไร/ขาดทุน (USD)"], idx: 12 },
  plPct: { names: ["กำไร/ขาดทุน (%)"], idx: 13 },
  actualW: { names: ["สัดส่วนจริง"], idx: 14 },
  symbol: { names: ["รหัสดึงราคา"], idx: 15 },
  logo: { names: ["โลโก้"], idx: 16 },
  dr: { names: ["DR ในไทย", "DR"], idx: 17 },
  divFreq: { names: ["ความถี่ปันผล"], idx: 20 },
  dps: { names: ["ปันผลต่อหุ้นต่อปี (USD)", "ปันผลต่อหุ้นต่อปี"], idx: 21 },
  divYield: { names: ["อัตราปันผล"], idx: 22 },
  divUSD: { names: ["ปันผลต่อปี (USD)"], idx: 23 },
  divNetUSD: { names: ["ปันผลต่อปีหลังภาษี (USD)"], idx: 24 },
  divTargetNetUSD: { names: ["ปันผลหลังภาษีเมื่อถึงเป้า (USD/ปี)", "ปันผลหลังภาษีเมื่อถึงเป้า"], idx: 25 },
};
const DIV_FREQS = ["รายเดือน", "รายไตรมาส", "รายครึ่งปี", "รายปี", "ไม่จ่าย"];
const DIV_PER_YEAR = { "รายเดือน": 12, "รายไตรมาส": 4, "รายครึ่งปี": 2, "รายปี": 1, "ไม่จ่าย": 0 };

function parseSummary(table) {
  // แถว 2–4 ของแท็บพอร์ต เป็นคู่ "ป้ายชื่อ | ค่า" ในคอลัมน์ A|B, D|E, G|H
  const pairs = {};
  rowsOf(table).forEach((row) => {
    [[0, 1], [3, 4], [6, 7], [9, 10]].forEach(([a, b]) => {
      const label = norm(cellText(row[a]));
      if (label) pairs[label] = cellNum(row[b]);
    });
  });
  const get = (prefix) => {
    const key = Object.keys(pairs).find((k) => k.startsWith(norm(prefix)));
    return key !== undefined ? pairs[key] : null;
  };
  return {
    targetTHB: get("ทุนเป้าหมาย (บาท)"),
    targetUSD: get("ทุนเป้าหมาย (usd)"),
    rate: get("อัตราแลกเปลี่ยน"),
    investedTHB: get("ลงทุนแล้ว"),
    remainingTHB: get("เหลือถึงเป้า"),
    valueTHB: get("มูลค่าพอร์ต"),
    progress: get("ความคืบหน้า"),
    spread: get("ส่วนต่างเรท"),
    fallbackRate: get("เรทสำรอง"),
    rateLive: Object.keys(pairs).some((k) => k.startsWith(norm("อัตราแลกเปลี่ยนเรียลไทม์"))),
  };
}

function drSymbols(text) {
  return String(text || "").toUpperCase().split(/[\s,]+/).filter((s) => /^[A-Z0-9]{2,15}$/.test(s));
}

function parseHoldings(table) {
  const col = mapColumns(table, HOLDING_COLS, CONFIG.TAB_PORTFOLIO);
  const out = [];
  for (const row of rowsOf(table)) {
    const ticker = cellText(pick(row, col.ticker)).toUpperCase();
    // รายการหุ้นจบที่แถว "รวม" หรือแถวแรกที่ไม่ใช่ Ticker (เช่น ตารางสรุปตามกลุ่มด้านล่าง)
    if (ticker === "รวม" || !TICKER_RE.test(ticker)) break;
    const n = (k) => cellNum(pick(row, col[k]));
    const h = {
      ticker,
      group: cellText(pick(row, col.group)) || "อื่นๆ",
      targetW: n("targetW"),
      targetTHB: n("targetTHB"),
      investedTHB: n("investedTHB"),
      remainingTHB: n("remainingTHB"),
      progress: n("progress"),
      shares: n("shares"),
      price: n("price"),
      valueUSD: n("valueUSD") || 0,
      valueTHB: n("valueTHB"),
      costUSD: n("costUSD") || 0,
      plUSD: n("plUSD"),
      plPct: n("plPct"),
      actualW: n("actualW"),
      symbol: cellText(pick(row, col.symbol)) || ticker,
      logo: cellText(pick(row, col.logo)),
      dr: drSymbols(cellText(pick(row, col.dr))),
      divFreq: cellText(pick(row, col.divFreq)),
      dps: n("dps"),
      divYield: n("divYield"),
      divUSD: n("divUSD"),
      divNetUSD: n("divNetUSD"),
      divTargetNetUSD: n("divTargetNetUSD"),
    };
    h.divPerYear = DIV_PER_YEAR[h.divFreq] ?? (h.dps > 0 ? 4 : 0);
    if (!isNum(h.plUSD)) h.plUSD = h.valueUSD - h.costUSD;
    if (!isNum(h.plPct)) h.plPct = h.costUSD > 0 ? h.plUSD / h.costUSD : null;
    h.avgCost = isNum(h.shares) && h.shares > 0 ? h.costUSD / h.shares : null;
    h.priceMissing = !isNum(h.price) || h.price === 0; // GOOGLEFINANCE หาราคาไม่เจอ
    out.push(h);
  }
  return out;
}

/* ---------- แท็บ บันทึก ---------- */
const LEDGER_COLS = {
  date: { names: ["วันที่"], idx: 0 },
  side: { names: ["ประเภท"], idx: 1 },
  ticker: { names: ["Ticker"], idx: 2, required: true },
  qty: { names: ["จำนวนหุ้น"], idx: 3 },
  price: { names: ["ราคาต่อหุ้น"], idx: 4 },
  fee: { names: ["ค่าธรรมเนียม"], idx: 5 },
  netQty: { names: ["จำนวนหุ้นสุทธิ"], idx: 6 },
  netUSD: { names: ["เงินสุทธิ (USD)", "เงินสุทธิ"], idx: 7 },
  note: { names: ["หมายเหตุ"], idx: 8 },
  row: { names: ["แถว"], idx: 9 },
};

function parseLedger(table) {
  const col = mapColumns(table, LEDGER_COLS, CONFIG.TAB_LEDGER);
  const out = [];
  rowsOf(table).forEach((row, i) => {
    const ticker = cellText(pick(row, col.ticker)).toUpperCase();
    if (!TICKER_RE.test(ticker)) return;
    const side = cellText(pick(row, col.side)) || "ซื้อ";
    const isSell = side === "ขาย";
    const qty = cellNum(pick(row, col.qty));
    const price = cellNum(pick(row, col.price));
    const fee = cellNum(pick(row, col.fee)) || 0;
    let amount = cellNum(pick(row, col.netUSD));
    if (!isNum(amount) && isNum(qty) && isNum(price)) amount = isSell ? -(qty * price - fee) : qty * price + fee;
    out.push({
      order: i,
      row: cellNum(pick(row, col.row)), // เลขแถวจริงในชีต ใช้ตอนแก้ไข/ลบ
      ticker,
      side,
      isSell,
      qty,
      price,
      fee,
      amount,
      dateMs: cellDate(pick(row, col.date)),
      dateText: cellText(pick(row, col.date)),
      note: cellText(pick(row, col.note)),
    });
  });
  return out;
}

/* ---------- แท็บ ประเมินมูลค่า ---------- */
const VALUATION_COLS = {
  ticker: { names: ["Ticker"], idx: 0, required: true },
  price: { names: ["ราคาปัจจุบัน"], idx: 1 },
  epsAuto: { names: ["EPS 12 เดือน"], idx: 2 },
  epsManual: { names: ["EPS กรอกเอง"], idx: 3 },
  eps: { names: ["EPS ที่ใช้"], idx: 4 },
  growth: { names: ["การเติบโตกำไร", "การเติบโต"], idx: 5 },
  fairPE: { names: ["P/E ที่เหมาะสม"], idx: 6 },
  pe: { names: ["P/E ปัจจุบัน"], idx: 7 },
  dcf: { names: ["มูลค่า DCF"], idx: 8 },
  graham: { names: ["มูลค่า Graham"], idx: 9 },
  peValue: { names: ["มูลค่าตาม P/E"], idx: 10 },
  intrinsic: { names: ["มูลค่าที่แท้จริง"], idx: 11 },
  buyPrice: { names: ["ราคาที่ควรซื้อ"], idx: 12 },
  mos: { names: ["Margin of Safety"], idx: 13 },
  signal: { names: ["สัญญาณ"], idx: 14 },
  roic: { names: ["ROIC (12 เดือน)", "ROIC"], idx: 15 },
  roicSignal: { names: ["ROIC เทียบต้นทุนเงิน"], idx: 16 },
};

function parseValuation(table) {
  const col = mapColumns(table, VALUATION_COLS, CONFIG.TAB_VALUATION);
  const out = [];
  for (const row of rowsOf(table)) {
    const ticker = cellText(pick(row, col.ticker)).toUpperCase();
    // ตารางจบที่แถวแรกที่ไม่ใช่ Ticker เช่น ข้อความ "วิธีอ่านตาราง" ด้านล่าง
    if (!TICKER_RE.test(ticker)) break;
    const n = (k) => cellNum(pick(row, col[k]));
    out.push({
      ticker,
      price: n("price"),
      epsAuto: n("epsAuto"),
      epsManual: n("epsManual"),
      eps: n("eps"),
      growth: n("growth"),
      fairPE: n("fairPE"),
      pe: n("pe"),
      dcf: n("dcf"),
      graham: n("graham"),
      peValue: n("peValue"),
      intrinsic: n("intrinsic"),
      buyPrice: n("buyPrice"),
      mos: n("mos"),
      signal: cellText(pick(row, col.signal)),
      roic: n("roic"),
      roicSignal: cellText(pick(row, col.roicSignal)),
    });
  }
  return out;
}

function parseAssumptions(table) {
  const pairs = {};
  rowsOf(table).forEach((row) => {
    const label = norm(cellText(row[0]));
    if (label) pairs[label] = cellNum(row[1]);
  });
  const get = (prefix) => {
    const key = Object.keys(pairs).find((k) => k.startsWith(norm(prefix)));
    return key !== undefined ? pairs[key] : null;
  };
  return {
    discount: get("อัตราผลตอบแทนที่ต้องการ"),
    terminal: get("การเติบโตระยะยาว"),
    mos: get("margin of safety"),
    aaa: get("ผลตอบแทนหุ้นกู้"),
  };
}

async function fetchAll() {
  const T = CONFIG;
  // อ่านเป็นช่วง ๆ แยกกัน เพราะ gviz เดาชนิดข้อมูลทีละคอลัมน์ ถ้าอ่านทั้งแท็บที่ปนตัวหนังสือกับตัวเลข ค่าบางช่องจะหาย
  const results = await Promise.allSettled([
    gviz(T.TAB_PORTFOLIO, { range: "A2:K5", headers: 0 }),
    gviz(T.TAB_PORTFOLIO, { range: "A6:Z200", headers: 1 }),
    gviz(T.TAB_LEDGER, { query: "select A,B,C,D,E,F,G,H,I,J", headers: 1 }),
    gviz(T.TAB_VALUATION, { range: "A2:B5", headers: 0 }),
    gviz(T.TAB_VALUATION, { range: "A8:Q60", headers: 1 }),
  ]);
  const [summaryR, holdingsR, ledgerR, assumpR, valR] = results;
  // แท็บพอร์ตจำเป็น ส่วนแท็บอื่นถ้าอ่านไม่ได้ ให้ซ่อนเฉพาะส่วนนั้น
  if (holdingsR.status === "rejected") throw holdingsR.reason;

  const holdings = parseHoldings(holdingsR.value);
  const summary = summaryR.status === "fulfilled" ? parseSummary(summaryR.value) : {};
  const warnings = [];

  let ledger = [];
  if (ledgerR.status === "fulfilled") {
    try { ledger = parseLedger(ledgerR.value); } catch (e) { warnings.push(e.message); }
  } else warnings.push(ledgerR.reason.message);

  const valuation = { assumptions: {}, rows: [] };
  if (valR.status === "fulfilled") {
    try {
      valuation.rows = parseValuation(valR.value);
      if (assumpR.status === "fulfilled") valuation.assumptions = parseAssumptions(assumpR.value);
    } catch (e) { warnings.push(e.message); }
  }

  return buildModel(summary, holdings, ledger, valuation, warnings);
}

function buildModel(summary, holdings, ledger, valuation, warnings) {
  const totalUSD = holdings.reduce((s, h) => s + h.valueUSD, 0);
  const costUSD = holdings.reduce((s, h) => s + h.costUSD, 0);
  const totalTHBFromRows = holdings.reduce((s, h) => s + (isNum(h.valueTHB) ? h.valueTHB : 0), 0);
  const rate = isNum(summary.rate) && summary.rate > 0
    ? summary.rate
    : totalUSD > 0 && totalTHBFromRows > 0 ? totalTHBFromRows / totalUSD : null;

  holdings.forEach((h) => {
    if (!isNum(h.actualW)) h.actualW = totalUSD > 0 ? h.valueUSD / totalUSD : 0;
    h.gap = isNum(h.targetW) ? h.targetW - h.actualW : null;
  });

  // รวมตามกลุ่ม: เรียงตาม GROUP_ORDER ก่อน แล้วต่อด้วยกลุ่มอื่นที่อาจเพิ่มในชีตภายหลัง
  const groupNames = [...new Set(holdings.map((h) => h.group))].sort((a, b) => {
    const ia = GROUP_ORDER.indexOf(a), ib = GROUP_ORDER.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  const groups = groupNames.map((name) => {
    const items = holdings.filter((h) => h.group === name);
    const value = items.reduce((s, h) => s + h.valueUSD, 0);
    const cost = items.reduce((s, h) => s + h.costUSD, 0);
    return {
      name,
      count: items.length,
      valueUSD: value,
      costUSD: cost,
      targetW: items.reduce((s, h) => s + (isNum(h.targetW) ? h.targetW : 0), 0),
      actualW: totalUSD > 0 ? value / totalUSD : 0,
    };
  });

  // ปันผลคาดการณ์ต่อปี (คำนวณในชีต: จำนวนหุ้น × ปันผลต่อหุ้นต่อปี แล้วหักภาษี)
  const sumOf = (k) => holdings.reduce((s, h) => s + (isNum(h[k]) ? h[k] : 0), 0);
  const divGross = sumOf("divUSD");
  const divNet = sumOf("divNetUSD");
  const dividends = {
    grossUSD: divGross,
    netUSD: divNet,
    targetNetUSD: sumOf("divTargetNetUSD"),
    taxRate: divGross > 0 ? 1 - divNet / divGross : null,
    yieldOnValue: totalUSD > 0 ? divGross / totalUSD : 0,
    hasData: holdings.some((h) => isNum(h.dps)),
  };

  const pl = totalUSD - costUSD;
  return {
    dividends,
    rate,
    summary,
    holdings,
    groups,
    ledger,
    valuation,
    warnings,
    totals: { valueUSD: totalUSD, costUSD, plUSD: pl, plPct: costUSD > 0 ? pl / costUSD : 0 },
  };
}

/* =========================================================
   LOAD / CACHE / REFRESH
   ========================================================= */
function loadPrefs() {
  try {
    const p = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
    if (p.cur === "USD" || p.cur === "THB") state.cur = p.cur;
    if (p.sort) state.sort = p.sort;
    state.hide = p.hide === true;
    state.edit = sessionStorage.getItem("ledger-edit-on") === "1" && !!editCfg().key;
  } catch (e) { /* storage ปิดอยู่ ใช้ค่าตั้งต้น */ }
}
function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ cur: state.cur, sort: state.sort, hide: state.hide }));
    sessionStorage.setItem("ledger-edit-on", state.edit ? "1" : "0");
  } catch (e) { /* ignore */ }
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
    if (c && c.data && c.savedAt && c.sheetId === CONFIG.SHEET_ID) return c;
  } catch (e) { /* ignore */ }
  return null;
}
function saveCache() {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ sheetId: CONFIG.SHEET_ID, savedAt: state.updatedAt.getTime(), data: state.data }));
  } catch (e) { /* ignore */ }
}

async function load() {
  if (state.loading) return;
  state.loading = true;
  els.refreshBtn.classList.add("is-spinning");
  els.updatedAt.classList.add("is-loading");
  if (state.data) els.updatedText.textContent = "กำลังอัปเดต…";
  try {
    state.data = await fetchAll();
    state.updatedAt = new Date();
    state.stale = false;
    saveCache();
    if (state.data.warnings.length) {
      showBanner("warn", `โหลดข้อมูลบางส่วนไม่ได้: ${escapeHtml(state.data.warnings.join(" · "))}`);
    } else {
      hideBanner();
    }
    renderAll();
  } catch (err) {
    console.error(err);
    if (state.data) {
      state.stale = true;
      showBanner("error", `${escapeHtml(err.message)} — กำลังแสดงข้อมูลที่บันทึกไว้ล่าสุด <button type="button" class="link-btn" data-action="retry">ลองอีกครั้ง</button>`);
    } else {
      renderFatal(err);
    }
  } finally {
    state.loading = false;
    els.refreshBtn.classList.remove("is-spinning");
    els.updatedAt.classList.remove("is-loading");
    renderUpdated();
  }
}

function showBanner(kind, html) {
  els.banner.className = `banner banner--${kind}`;
  els.banner.innerHTML = html;
  els.banner.hidden = false;
}
function hideBanner() {
  els.banner.hidden = true;
}

function renderUpdated() {
  if (!state.updatedAt) {
    els.updatedText.textContent = state.loading ? "กำลังโหลดข้อมูล…" : "เชื่อมต่อไม่สำเร็จ";
    els.updatedAt.classList.toggle("is-error", !state.loading);
    return;
  }
  els.updatedAt.classList.remove("is-error");
  els.updatedText.textContent = `${state.stale ? "ข้อมูลเมื่อ" : "อัปเดต"} ${thaiDateTime(state.updatedAt)}`;
  els.updatedAt.classList.toggle("is-stale", state.stale);
}

function renderFatal(err) {
  const isAccess = err && err.kind === "access";
  const steps = isAccess
    ? `<ol class="fix-steps">
        <li>เปิด <a href="${SHEET_URL}" target="_blank" rel="noopener">Google Sheet</a> แล้วกด <b>Share (แชร์)</b></li>
        <li>ตรง General access เลือก <b>Anyone with the link</b> และสิทธิ์ <b>Viewer</b></li>
        <li>กลับมาที่หน้านี้แล้วกด "ลองอีกครั้ง"</li>
      </ol>`
    : `<p class="fix-text">ตรวจว่าชื่อแท็บและหัวคอลัมน์ในชีตตรงกับที่ตั้งไว้ใน <code>CONFIG</code> ของไฟล์ <code>script.js</code></p>`;
  els.heroCard.innerHTML = `
    <div class="fatal">
      <p class="hero-label">โหลดข้อมูลไม่สำเร็จ</p>
      <p class="fatal-msg">${escapeHtml(err ? err.message : "ไม่ทราบสาเหตุ")}</p>
      ${steps}
      <button type="button" class="pill-btn pill-btn--light" data-action="retry">ลองอีกครั้ง</button>
    </div>`;
  els.currencySeg.classList.add("is-disabled");
  els.goalCard.hidden = true;
  els.allocCard.hidden = true;
  els.nextCard.hidden = true;
  els.moversCard.hidden = true;
}

/* =========================================================
   RENDER: OVERVIEW
   ========================================================= */
const editBtn = (act, label, attrs = "", extra = "") =>
  `<button type="button" class="mini-btn edit-only ${extra}" data-act="${act}" ${attrs}>${label}</button>`;

function renderHero() {
  const { totals, holdings } = state.data;
  const r = fxRate();
  const big = splitBigNumber(showTHB() ? totals.valueUSD * r : totals.valueUSD);
  const cur = showTHB() ? "THB" : "USD";
  let altLine = showTHB()
    ? `≈ ${formatMoney(totals.valueUSD, "USD")}`
    : r ? `≈ ${formatMoney(totals.valueUSD * r, "THB")}` : "";
  if (state.hide) altLine = "";
  const fxLine = r ? `<span class="hero-fx">1 USD = ${fmtNum(r, 2)} THB${state.data.summary.rateLive ? " · เรียลไทม์" : ""}</span>` : "";
  const missing = holdings.filter((h) => h.priceMissing && h.shares > 0);
  const number = state.hide
    ? `<span class="hero-number__int">${MASK}</span><span class="hero-number__cur">${cur}</span>`
    : `<span class="hero-number__int">${big.sign}${big.int}</span><span class="hero-number__dec">${big.dec}</span><span class="hero-number__cur">${cur}</span>`;

  els.heroCard.innerHTML = `
    <p class="hero-label">มูลค่าพอร์ตทั้งหมด</p>
    <div class="hero-number">${number}</div>
    <p class="hero-sub">${altLine}${fxLine}</p>
    <div class="hero-stats">
      <div class="hero-stat">
        <span class="hero-stat__label">ต้นทุนรวม</span>
        <span class="hero-stat__value">${money(totals.costUSD).main}</span>
      </div>
      <div class="hero-stat">
        <span class="hero-stat__label">กำไร/ขาดทุน</span>
        <span class="hero-stat__value ${tone(totals.plUSD)}">${pctArrow(totals.plPct)}</span>
        <span class="hero-stat__sub ${tone(totals.plUSD)}">${signedMoney(totals.plUSD)}</span>
      </div>
    </div>
    <div class="hero-foot">
      <span>${holdings.length} สินทรัพย์</span><span>·</span><span>${state.data.groups.length} กลุ่ม</span>
      ${missing.length ? `<span class="hero-warn">หาราคาไม่เจอ: ${missing.map((h) => escapeHtml(h.ticker)).join(", ")}</span>` : ""}
    </div>`;
}

function renderGoal() {
  const s = state.data.summary;
  if (!isNum(s.targetTHB) || s.targetTHB <= 0) {
    els.goalCard.hidden = true;
    return;
  }
  els.goalCard.hidden = false;
  const invested = isNum(s.investedTHB) ? s.investedTHB : null;
  const progress = isNum(s.progress) ? s.progress : invested !== null ? invested / s.targetTHB : 0;
  const remaining = isNum(s.remainingTHB) ? s.remainingTHB : invested !== null ? Math.max(0, s.targetTHB - invested) : null;
  const pct = clamp(progress * 100, 0, 100);

  els.goalCard.innerHTML = `
    <header class="card-head">
      <h2>เป้าหมายเงินลงทุน</h2>
      <span class="card-head__end">
        ${editBtn("settings", "แก้ไข")}
        <span class="chip chip--accent">${formatPct(progress)}</span>
      </span>
    </header>
    <div class="goal-amount">
      <strong>${priv(fmtNum(invested, 0))}</strong>
      <span>/ ${privMoney(s.targetTHB, "THB", 0)}</span>
    </div>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct.toFixed(1)}" aria-label="ความคืบหน้าสู่เป้าหมาย">
      <span style="width:${pct}%"></span>
      <i style="left:25%"></i><i style="left:50%"></i><i style="left:75%"></i>
    </div>
    <div class="mini-stats">
      <div><span>ลงทุนแล้ว</span><b>${privMoney(invested, "THB", 0)}</b></div>
      <div><span>เหลืออีก</span><b>${privMoney(remaining, "THB", 0)}</b></div>
      ${isNum(s.targetUSD) ? `<div><span>เป้าหมายเป็น USD</span><b>${privMoney(s.targetUSD, "USD", 0)}</b></div>` : ""}
    </div>`;
}

function renderAllocation() {
  const { groups, totals } = state.data;
  if (!groups.length) {
    els.allocCard.hidden = true;
    return;
  }
  els.allocCard.hidden = false;
  drawAllocChart();

  const top = [...groups].sort((a, b) => b.actualW - a.actualW)[0];
  els.donutCenter.innerHTML = `
    <span class="donut-center__label">${escapeHtml(top.name)}</span>
    <span class="donut-center__value">${formatPct(top.actualW)}</span>
    <span class="donut-center__sub">${state.hide ? "ของพอร์ต" : `ของ ${money(totals.valueUSD, 0).main}`}</span>`;

  els.allocLegend.innerHTML = groups.map((g) => {
    const diff = g.actualW - g.targetW;
    const scale = Math.max(g.actualW, g.targetW, 0.0001) * 1.15;
    const diffLabel = Math.abs(diff) < 0.005 ? "ตรงเป้า" : diff > 0 ? `เกิน ${formatPct(diff)}` : `ขาด ${formatPct(-diff)}`;
    const diffClass = Math.abs(diff) < 0.005 ? "chip--ok" : diff > 0 ? "chip--over" : "chip--under";
    return `
      <li style="--c:${colorOf(g.name)}">
        <div class="legend-top">
          <span class="dot"></span>
          <span class="legend-label">${escapeHtml(g.name)}</span>
          <span class="legend-pct">${formatPct(g.actualW)}</span>
          <span class="chip ${diffClass}">${diffLabel}</span>
        </div>
        <div class="wbar" title="จริง ${formatPct(g.actualW)} · เป้าหมาย ${formatPct(g.targetW)}">
          <span class="wbar__fill" style="width:${clamp((g.actualW / scale) * 100, 0, 100)}%"></span>
          <span class="wbar__target" style="left:${clamp((g.targetW / scale) * 100, 0, 100)}%"></span>
        </div>
        <div class="legend-meta"><span>${money(g.valueUSD).main}</span><span>เป้า ${formatPct(g.targetW)}</span></div>
        ${groupSplit(g)}
      </li>`;
  }).join("");
}

// แบ่งเปอร์เซ็นภายในกลุ่ม: แต่ละตัวคิดเป็นกี่ % ของกลุ่ม (เป้าหมาย เทียบ ถือจริง)
function groupSplit(g) {
  const members = state.data.holdings.filter((h) => h.group === g.name);
  if (!members.length) return "";
  const tSum = members.reduce((s, h) => s + (h.targetW || 0), 0);
  const vSum = members.reduce((s, h) => s + (h.valueUSD || 0), 0);
  const rows = members
    .map((h) => ({ h, t: tSum > 0 ? (h.targetW || 0) / tSum : 0, a: vSum > 0 ? (h.valueUSD || 0) / vSum : 0 }))
    .sort((x, y) => y.t - x.t || y.a - x.a)
    .map(({ h, t, a }) => {
      const scale = Math.max(t, a, 0.0001) * 1.15;
      return `
        <li>
          <div class="split-top">
            <span class="split-ticker">${escapeHtml(h.ticker)}</span>
            <span class="split-port">${formatPct(h.targetW)} ของพอร์ต</span>
            <span class="split-pct"><b>${formatPct(t)}</b> <small>จริง ${formatPct(a)}</small></span>
          </div>
          <div class="wbar wbar--thin" title="ในกลุ่ม: เป้า ${formatPct(t)} · จริง ${formatPct(a)}">
            <span class="wbar__fill" style="width:${clamp((a / scale) * 100, 0, 100)}%"></span>
            <span class="wbar__target" style="left:${clamp((t / scale) * 100, 0, 100)}%"></span>
          </div>
        </li>`;
    }).join("");
  return `
    <details class="legend-split" ${state.splitOpen && state.splitOpen.has(g.name) ? "open" : ""} data-group="${escapeHtml(g.name)}">
      <summary>แบ่งในกลุ่ม · ${members.length} ตัว</summary>
      <p class="split-head"><span>สัดส่วนในกลุ่ม</span><span>เป้า · จริง</span></p>
      <ul>${rows}</ul>
    </details>`;
}
document.addEventListener("toggle", (e) => {
  const d = e.target;
  if (d instanceof HTMLDetailsElement && d.dataset.keep === "div-target") { state.divTargetOpen = d.open; return; }
  if (!(d instanceof HTMLDetailsElement) || !d.classList.contains("legend-split")) return;
  state.splitOpen = state.splitOpen || new Set();
  d.open ? state.splitOpen.add(d.dataset.group) : state.splitOpen.delete(d.dataset.group);
}, true);

function drawAllocChart() {
  if (!state.data || els.allocCard.hidden || els.allocChart.offsetParent === null) return;
  const segments = state.data.groups
    .filter((g) => g.valueUSD > 0)
    .map((g) => ({ value: g.valueUSD, color: colorOf(g.name) }));
  drawDonut(els.allocChart, segments);
}

function drawDonut(canvas, segments) {
  const dpr = window.devicePixelRatio || 1;
  const size = canvas.clientWidth || 200;
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);

  const thick = size * 0.13;
  const r = size / 2 - thick / 2 - 2;
  const cx = size / 2, cy = size / 2;
  ctx.lineWidth = thick;
  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();

  const total = segments.reduce((s, x) => s + x.value, 0);
  if (total <= 0) return;
  const gap = segments.length > 1 ? 0.04 : 0;
  let angle = -Math.PI / 2;
  segments.forEach((s) => {
    const sweep = (s.value / total) * Math.PI * 2;
    const start = angle + gap / 2;
    const end = angle + sweep - gap / 2;
    if (end > start) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, start, end);
      ctx.strokeStyle = s.color;
      ctx.stroke();
    }
    angle += sweep;
  });
}

function renderNextBuy() {
  const under = state.data.holdings
    .filter((h) => isNum(h.gap) && h.gap > 0.0005)
    .sort((a, b) => b.gap - a.gap)
    .slice(0, 5);
  if (!under.length) {
    els.nextCard.hidden = true;
    return;
  }
  els.nextCard.hidden = false;
  els.nextCard.innerHTML = `
    <header class="card-head">
      <h2>ห่างจากเป้าหมายมากที่สุด</h2>
      <span class="card-sub">เทียบแผนในชีต</span>
    </header>
    <ul class="rank-list">
      ${under.map((h) => `
        <li>
          <a class="rank-row" href="#holdings" data-open="${escapeHtml(h.ticker)}">
            ${avatar(h.ticker, h.group, true)}
            <span class="rank-id">
              <span class="rank-name">${escapeHtml(h.ticker)}</span>
              <span class="rank-sub">${formatPct(h.actualW)} → เป้า ${formatPct(h.targetW)}</span>
            </span>
            <span class="rank-fig">
              <span class="chip chip--under">ขาด ${formatPct(h.gap)}</span>
              ${isNum(h.remainingTHB) ? `<span class="rank-hint">เหลือ ${privMoney(h.remainingTHB, "THB", 0)}</span>` : ""}
            </span>
          </a>
        </li>`).join("")}
    </ul>`;
}

function divLabel(h) {
  const n = h.divPerYear;
  return n ? `${escapeHtml(h.divFreq || "")} · ${n} ครั้ง/ปี` : "ไม่จ่ายปันผล";
}

function renderDividends() {
  const d = state.data.dividends;
  if (!d || !d.hasData) { els.divCard.hidden = true; return; }
  els.divCard.hidden = false;
  const payers = state.data.holdings
    .filter((h) => (h.divNetUSD || 0) > 0)
    .sort((a, b) => b.divNetUSD - a.divNetUSD);
  const notYet = state.data.holdings.filter((h) => (h.dps || 0) > 0 && !((h.shares || 0) > 0)).map((h) => h.ticker);
  const tax = isNum(d.taxRate) && d.taxRate > 0.001 ? `หลังหักภาษี ${formatPct(d.taxRate, 0)}` : "ต่อปี";
  const target = state.data.summary.targetTHB;
  els.divCard.innerHTML = `
    <header class="card-head">
      <h2>ปันผลคาดการณ์ต่อปี</h2>
      <span class="card-sub">${tax}</span>
    </header>
    <div class="div-hero">
      <div>
        <div class="div-hero__value">${money(d.netUSD).main}</div>
        <div class="div-hero__sub">เฉลี่ยเดือนละ ${money(d.netUSD / 12).main} · ก่อนภาษี ${money(d.grossUSD).main}</div>
      </div>
      <span class="chip">อัตราปันผลพอร์ต ${formatPct(d.yieldOnValue)}</span>
    </div>
    ${d.targetNetUSD > 0 ? `
    <div class="div-target">
      <p class="div-target__head">ถ้าซื้อครบตามเป้า${isNum(target) ? ` ${privMoney(target, "THB", 0)}` : ""} จะได้ปันผล</p>
      <div class="div-target__figs">
        <div><span>เฉลี่ยต่อเดือน</span><b>${money(d.targetNetUSD / 12).main}</b></div>
        <div><span>ต่อปี</span><b>${money(d.targetNetUSD).main}</b></div>
      </div>
      <details class="val-more" data-keep="div-target" ${state.divTargetOpen ? "open" : ""}>
        <summary>แยกรายตัวเมื่อครบเป้า</summary>
        <ul class="target-list">
          ${state.data.holdings.filter((h) => h.divTargetNetUSD > 0).sort((a, b) => b.divTargetNetUSD - a.divTargetNetUSD).map((h) => `
          <li>
            <span class="target-list__id"><b>${escapeHtml(h.ticker)}</b><small>${escapeHtml(h.divFreq || "")}</small></span>
            <span class="target-list__fig"><b>${money(h.divTargetNetUSD / 12).main}/เดือน</b><small>${money(h.divTargetNetUSD).main}/ปี</small></span>
          </li>`).join("")}
        </ul>
      </details>
    </div>` : ""}
    ${payers.length ? `
    <ul class="rank-list">
      ${payers.slice(0, 5).map(payerRow).join("")}
    </ul>
    ${payers.length > 5 ? `<details class="val-more"><summary>ดูอีก ${payers.length - 5} ตัว</summary><ul class="rank-list">${payers.slice(5).map(payerRow).join("")}</ul></details>` : ""}` : `<p class="detail-note">ยังไม่มีตัวที่ถืออยู่และจ่ายปันผล</p>`}
    ${notYet.length ? `<p class="detail-note">จ่ายปันผลแต่ยังไม่ได้ซื้อ: ${notYet.map(escapeHtml).join(", ")}</p>` : ""}
    <p class="detail-note">คำนวณจากปันผล 12 เดือนล่าสุดหรืออัตราปัจจุบัน ปันผลจริงขึ้นลงได้ โดยเฉพาะกองทุน covered call ที่จ่ายรายเดือน</p>`;
}

function payerRow(h) {
  return `
        <li>
          <a class="rank-row" href="#holdings" data-open="${escapeHtml(h.ticker)}">
            ${avatar(h.ticker, h.group, true)}
            <span class="rank-id">
              <span class="rank-name">${escapeHtml(h.ticker)}</span>
              <span class="rank-sub">${divLabel(h)} · ${formatPct(h.divYield)}</span>
            </span>
            <span class="rank-fig">
              <span class="rank-amt">${money(h.divNetUSD).main}/ปี</span>
              ${h.divPerYear ? `<span class="rank-hint">ครั้งละ ≈ ${money(h.divNetUSD / h.divPerYear).main}</span>` : ""}
            </span>
          </a>
        </li>`;
}

function renderMovers() {
  const ranked = state.data.holdings.filter((h) => h.costUSD > 0 && isNum(h.plPct) && !h.priceMissing);
  if (ranked.length < 2) {
    els.moversCard.hidden = true;
    return;
  }
  els.moversCard.hidden = false;
  const sorted = [...ranked].sort((a, b) => b.plPct - a.plPct);
  const n = Math.min(3, Math.floor(sorted.length / 2));
  const best = sorted.slice(0, n);
  const worst = sorted.slice(-n).reverse();
  const row = (h) => `
    <li>
      <a class="rank-row" href="#holdings" data-open="${escapeHtml(h.ticker)}">
        ${avatar(h.ticker, h.group, true)}
        <span class="rank-id"><span class="rank-name">${escapeHtml(h.ticker)}</span><span class="rank-sub">${signedMoney(h.plUSD)}</span></span>
        <span class="rank-fig"><span class="pct ${tone(h.plPct)}">${pctArrow(h.plPct)}</span></span>
      </a>
    </li>`;
  els.moversCard.innerHTML = `
    <header class="card-head"><h2>ผลงานรายตัว</h2><span class="card-sub">เทียบกับต้นทุน</span></header>
    <div class="movers">
      <div><p class="movers-title is-gain">ดีที่สุด</p><ul class="rank-list">${best.map(row).join("")}</ul></div>
      <div><p class="movers-title is-loss">แย่ที่สุด</p><ul class="rank-list">${worst.map(row).join("")}</ul></div>
    </div>`;
}

/* =========================================================
   RENDER: HOLDINGS
   ========================================================= */
function renderGroupTabs() {
  const { groups, holdings } = state.data;
  if (state.group !== "all" && !groups.some((g) => g.name === state.group)) state.group = "all";
  const tabs = [{ name: "all", label: "ทั้งหมด", count: holdings.length }].concat(
    groups.map((g) => ({ name: g.name, label: g.name, count: g.count }))
  );
  els.groupTabs.innerHTML = tabs.map((t) => {
    const active = state.group === t.name;
    const dot = t.name === "all" ? "" : `<span class="dot" style="--c:${colorOf(t.name)}"></span>`;
    return `<button type="button" class="pill-tab ${active ? "is-active" : ""}" role="tab" aria-selected="${active}" data-group="${escapeHtml(t.name)}">${dot}${escapeHtml(t.label)}<span class="pill-count">${t.count}</span></button>`;
  }).join("");
}

function sortedHoldings() {
  const q = state.search.toLowerCase();
  const list = state.data.holdings.filter((h) =>
    (state.group === "all" || h.group === state.group) && (!q || h.ticker.toLowerCase().includes(q))
  );
  const by = {
    value: (a, b) => b.valueUSD - a.valueUSD,
    gain: (a, b) => (b.plPct ?? -Infinity) - (a.plPct ?? -Infinity),
    loss: (a, b) => (a.plPct ?? Infinity) - (b.plPct ?? Infinity),
    gap: (a, b) => (b.gap ?? -Infinity) - (a.gap ?? -Infinity),
    name: (a, b) => a.ticker.localeCompare(b.ticker),
  };
  return list.sort(by[state.sort] || by.value);
}

function renderHoldings() {
  renderGroupTabs();
  els.sortSelect.value = state.sort;
  const list = sortedHoldings();
  const sumUSD = list.reduce((s, h) => s + h.valueUSD, 0);
  els.listCount.textContent = `${list.length} สินทรัพย์ · ${money(sumUSD).main}`;
  els.emptyState.hidden = list.length > 0;
  els.assetList.hidden = list.length === 0;

  els.assetList.innerHTML = list.map((h) => {
    const open = state.openTicker === h.ticker;
    const m = money(h.valueUSD);
    return `
      <div class="asset-row ${open ? "is-open" : ""}" style="--c:${colorOf(h.group)}">
        <button type="button" class="asset-row__main" data-ticker="${escapeHtml(h.ticker)}" aria-expanded="${open}">
          ${avatar(h.ticker, h.group)}
          <span class="asset-row__id">
            <span class="asset-row__name">${escapeHtml(h.ticker)}</span>
            <span class="asset-row__category"><span class="dot"></span>${escapeHtml(h.group)} · ${formatPct(h.actualW)}</span>
          </span>
          <span class="asset-row__mid" aria-hidden="true">
            <span><small>จำนวนหุ้น</small>${privShares(h.shares)}</span>
            <span><small>ราคาล่าสุด</small>${h.priceMissing ? "–" : formatMoney(h.price, "USD")}</span>
            <span><small>ต้นทุนรวม</small>${money(h.costUSD).main}</span>
            <span><small>สัดส่วน / เป้า</small>${formatPct(h.actualW)} / ${formatPct(h.targetW)}</span>
          </span>
          <span class="asset-row__figures">
            <span class="asset-row__value">${m.main}</span>
            <span class="asset-row__change ${tone(h.plPct)}">${h.priceMissing ? "ไม่มีราคา" : pctArrow(h.plPct)}</span>
          </span>
          <svg class="asset-row__chevron" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>
        </button>
        <div class="asset-row__detail" ${open ? "" : "hidden"}>${open ? holdingDetail(h) : ""}</div>
      </div>`;
  }).join("");
}

function holdingDetail(h) {
  const val = state.data.valuation.rows.find((v) => v.ticker === h.ticker);
  const trades = state.data.ledger.filter((t) => t.ticker === h.ticker);
  const scale = Math.max(h.actualW || 0, h.targetW || 0, 0.0001) * 1.15;
  const prog = isNum(h.progress) ? clamp(h.progress * 100, 0, 100) : null;
  const stat = (label, value) => `<div class="detail-item"><div class="detail-item__label">${label}</div><div class="detail-item__value">${value}</div></div>`;
  const t = escapeHtml(h.ticker);

  return `
    <div class="edit-actions edit-only">
      ${editBtn("trade-add", "+ บันทึกซื้อ/ขาย", `data-ticker="${t}"`, "mini-btn--primary")}
      ${editBtn("holding-edit", "แก้ไขหุ้น", `data-ticker="${t}"`)}
      ${editBtn("holding-delete", "ลบ", `data-ticker="${t}"`, "mini-btn--danger")}
    </div>
    <div class="detail-grid">
      ${stat("จำนวนหุ้น", privShares(h.shares))}
      ${stat("ราคาล่าสุด", h.priceMissing ? `<span class="is-loss">หาราคาไม่เจอ (${escapeHtml(h.symbol)})</span>` : formatMoney(h.price, "USD"))}
      ${stat("ต้นทุนเฉลี่ย/หุ้น", formatMoney(h.avgCost, "USD"))}
      ${stat("ต้นทุนรวม", money(h.costUSD).main)}
      ${stat("มูลค่าตลาด", money(h.valueUSD).main)}
      ${stat("กำไร/ขาดทุน", `<span class="${tone(h.plUSD)}">${signedMoney(h.plUSD)}</span>`)}
    </div>
    ${isNum(h.targetW) ? `
    <div class="detail-block">
      <div class="detail-block__head"><span>สัดส่วนในพอร์ต</span><span><b>${formatPct(h.actualW)}</b> / เป้า ${formatPct(h.targetW)}</span></div>
      <div class="wbar">
        <span class="wbar__fill" style="width:${clamp(((h.actualW || 0) / scale) * 100, 0, 100)}%"></span>
        <span class="wbar__target" style="left:${clamp((h.targetW / scale) * 100, 0, 100)}%"></span>
      </div>
    </div>` : ""}
    ${prog !== null ? `
    <div class="detail-block">
      <div class="detail-block__head"><span>ลงทุนแล้วเทียบเงินเป้าหมาย</span><span><b>${formatPct(h.progress)}</b></span></div>
      <div class="progress progress--sm"><span style="width:${prog}%"></span></div>
      <div class="detail-block__foot"><span>${privMoney(h.investedTHB, "THB", 0)} / ${privMoney(h.targetTHB, "THB", 0)}</span><span>เหลือ ${privMoney(h.remainingTHB, "THB", 0)}</span></div>
    </div>` : ""}
    ${divBlock(h)}
    ${drBlock(h)}
    ${val ? valuationMini(val) : ""}
    ${trades.length ? `<p class="detail-note">มีบันทึกซื้อขาย ${trades.length} รายการ · <a href="#ledger" data-ledger="${t}">ดูรายการ</a></p>` : ""}`;
}

function divBlock(h) {
  if (!isNum(h.dps) && !h.divFreq) return "";
  if (!(h.dps > 0)) {
    return `<div class="detail-block"><div class="detail-block__head"><span>ปันผล</span><span>ไม่จ่ายปันผล</span></div></div>`;
  }
  const per = h.divPerYear || 0;
  const held = (h.shares || 0) > 0;
  return `
    <div class="detail-block">
      <div class="detail-block__head"><span>ปันผล</span><span>${divLabel(h)}</span></div>
      <div class="mini-stats">
        <div><span>ต่อหุ้นต่อปี</span><b>${formatMoney(h.dps, "USD")}</b></div>
        <div><span>อัตราปันผล</span><b>${formatPct(h.divYield)}</b></div>
        ${held ? `<div><span>ได้ต่อปี (หลังภาษี)</span><b>${money(h.divNetUSD).main}</b></div>` : ""}
        ${held && per ? `<div><span>ได้ต่อครั้ง</span><b>≈ ${money(h.divNetUSD / per).main}</b></div>` : ""}
        ${isNum(h.divTargetNetUSD) && h.divTargetNetUSD > 0 ? `<div><span>ครบเป้า/เดือน</span><b>${money(h.divTargetNetUSD / 12).main}</b></div><div><span>ครบเป้า/ปี</span><b>${money(h.divTargetNetUSD).main}</b></div>` : ""}
      </div>
    </div>`;
}

function roicInfo(v) {
  const s = String(v.roicSignal || "");
  const kind = s.startsWith("ดีเยี่ยม") ? "chip--ok" : s.startsWith("ดี") ? "chip--ok" : s.startsWith("ต่ำ") ? "chip--over" : "";
  return { title: s.split(":")[0].trim() || "ไม่มีข้อมูล", detail: s.split(":").slice(1).join(":").trim(), kind };
}

function roicLine(v) {
  const r = roicInfo(v);
  return `
    <div class="roic-line">
      <span class="roic-line__k">ROIC</span>
      <b>${isNum(v.roic) ? formatPct(v.roic) : "–"}</b>
      <span class="chip ${r.kind}">${escapeHtml(r.title)}</span>
      ${r.detail ? `<span class="roic-line__hint">${escapeHtml(r.detail)}</span>` : ""}
    </div>`;
}

function drBlock(h) {
  const list = h.dr || [];
  return `
    <div class="detail-block dr-block">
      <div class="detail-block__head"><span>ซื้อในไทยผ่าน DR</span>${list.length ? `<span>${list.length} ตัวเลือก</span>` : ""}</div>
      ${list.length
        ? `<div class="dr-chips">${list.map((s, i) => `<span class="dr-chip${i === 0 ? " is-main" : ""}">${escapeHtml(s)}</span>`).join("")}</div>
           <p class="detail-note">ซื้อเป็นเงินบาทในบัญชีหุ้นไทย ตัวเลขท้ายชื่อบอกผู้ออก DR ตรวจชื่อและสภาพคล่องในแอปก่อนซื้อ</p>`
        : `<p class="detail-note">ยังไม่มี DR ในไทยสำหรับตัวนี้ ต้องซื้อผ่านบัญชีหุ้นสหรัฐ</p>`}
    </div>`;
}

function signalInfo(text) {
  const t = String(text || "");
  const [head, ...rest] = t.split(":");
  const detail = rest.join(":").trim();
  if (t.startsWith("น่าสนใจ")) return { kind: "buy", title: head.trim(), detail };
  if (t.startsWith("รอ")) return { kind: "wait", title: head.trim(), detail };
  if (t.startsWith("แพง")) return { kind: "high", title: head.trim(), detail };
  return { kind: "na", title: head.trim() || "ไม่มีข้อมูล", detail };
}

function valuationMini(v) {
  const sig = signalInfo(v.signal);
  if (!isNum(v.intrinsic)) {
    return `<div class="detail-block detail-block--val"><div class="detail-block__head"><span>ประเมินมูลค่า</span><span class="signal signal--na">${escapeHtml(sig.title)}</span></div>${sig.detail ? `<p class="detail-note">${escapeHtml(sig.detail)}</p>` : ""}</div>`;
  }
  return `
    <div class="detail-block detail-block--val">
      <div class="detail-block__head"><span>ประเมินมูลค่า</span><span class="signal signal--${sig.kind}">${escapeHtml(sig.title)}</span></div>
      <div class="mini-stats">
        <div><span>มูลค่าที่แท้จริง</span><b>${formatMoney(v.intrinsic, "USD")}</b></div>
        <div><span>ราคาที่ควรซื้อ</span><b>${formatMoney(v.buyPrice, "USD")}</b></div>
        <div><span>MoS ตอนนี้</span><b class="${tone(v.mos)}">${formatPct(v.mos)}</b></div>
        ${isNum(v.roic) ? `<div><span>ROIC</span><b>${formatPct(v.roic)}</b></div>` : ""}
      </div>
      <a class="detail-link" href="#valuation">ดูรายละเอียดการประเมิน →</a>
    </div>`;
}

/* =========================================================
   RENDER: VALUATION
   ========================================================= */
function renderValuation() {
  const { assumptions, rows } = state.data.valuation;
  const chips = [
    ["Discount rate", assumptions.discount],
    ["เติบโตระยะยาว", assumptions.terminal],
    ["Margin of Safety", assumptions.mos],
    ["หุ้นกู้ AAA", assumptions.aaa],
  ].filter(([, v]) => isNum(v));
  els.valAssumptions.innerHTML = chips.map(([k, v]) => `<span class="chip"><span class="chip-k">${k}</span>${formatPct(v)}</span>`).join("")
    + editBtn("assumptions-edit", "แก้ไขสมมติฐาน")
    + editBtn("valuation-add", "+ เพิ่มหุ้นที่จะประเมิน", "", "mini-btn--primary");

  if (!rows.length) {
    els.valGrid.innerHTML = `<p class="empty-state">ยังไม่มีข้อมูลในแท็บ "${escapeHtml(CONFIG.TAB_VALUATION)}"</p>`;
    return;
  }
  const order = { buy: 0, wait: 1, high: 2, na: 3 };
  const sorted = [...rows].sort((a, b) => order[signalInfo(a.signal).kind] - order[signalInfo(b.signal).kind] || (b.mos ?? -9) - (a.mos ?? -9));
  els.valGrid.innerHTML = sorted.map(valuationCard).join("");
}

function valuationCard(v) {
  const sig = signalInfo(v.signal);
  const h = state.data.holdings.find((x) => x.ticker === v.ticker);
  const t = escapeHtml(v.ticker);
  const head = `
    <header class="val-card__head">
      ${avatar(v.ticker, h ? h.group : "หุ้นรายตัว")}
      <div class="val-card__id">
        <h3>${t}</h3>
        <span>P/E ${fmtMultiple(v.pe)} · เหมาะสม ${fmtMultiple(v.fairPE)}</span>
      </div>
      <span class="signal signal--${sig.kind}">${escapeHtml(sig.title)}</span>
    </header>`;
  const actions = `
    <div class="edit-actions edit-only">
      ${editBtn("valuation-edit", "แก้ไขการประเมิน", `data-ticker="${t}"`)}
      ${editBtn("valuation-delete", "นำออก", `data-ticker="${t}"`, "mini-btn--danger")}
    </div>`;

  if (!isNum(v.intrinsic) || v.intrinsic <= 0 || !isNum(v.price)) {
    return `
      <article class="val-card val-card--na">
        ${head}
        <dl class="val-stats">
          <div><dt>ราคาปัจจุบัน</dt><dd>${formatMoney(v.price, "USD")}</dd></div>
          <div><dt>EPS ที่ใช้</dt><dd class="${tone(v.eps)}">${fmtNum(v.eps, 2)}</dd></div>
        </dl>
        <p class="val-note">${escapeHtml(sig.detail || "ประเมินด้วยวิธีกำไรไม่ได้")}</p>
        ${roicLine(v)}
        ${actions}
      </article>`;
  }

  const max = Math.max(v.price, v.intrinsic) * 1.2;
  const pos = (x) => clamp((x / max) * 100, 0, 100);
  const pBuy = isNum(v.buyPrice) ? pos(v.buyPrice) : 0;
  const pIv = pos(v.intrinsic);
  const pPrice = pos(v.price);

  return `
    <article class="val-card">
      ${head}
      <div class="val-scale" role="img" aria-label="ราคา ${fmtNum(v.price)} USD เทียบราคาที่ควรซื้อ ${fmtNum(v.buyPrice)} USD และมูลค่าที่แท้จริง ${fmtNum(v.intrinsic)} USD">
        <div class="val-scale__track">
          <span class="zone zone--buy" style="left:0;width:${pBuy}%"></span>
          <span class="zone zone--wait" style="left:${pBuy}%;width:${Math.max(0, pIv - pBuy)}%"></span>
          <span class="zone zone--high" style="left:${pIv}%;width:${Math.max(0, 100 - pIv)}%"></span>
          <span class="val-scale__marker" style="left:${pPrice}%"></span>
        </div>
        <div class="val-scale__legend">
          <span><i class="zone-dot zone-dot--buy"></i>น่าซื้อ</span>
          <span><i class="zone-dot zone-dot--wait"></i>รอ</span>
          <span><i class="zone-dot zone-dot--high"></i>แพง</span>
          <span><i class="zone-dot zone-dot--price"></i>ราคาตอนนี้</span>
        </div>
      </div>
      <dl class="val-stats">
        <div><dt>ราคาปัจจุบัน</dt><dd>${formatMoney(v.price, "USD")}</dd></div>
        <div><dt>ราคาที่ควรซื้อ</dt><dd>${formatMoney(v.buyPrice, "USD")}</dd></div>
        <div><dt>มูลค่าที่แท้จริง</dt><dd>${formatMoney(v.intrinsic, "USD")}</dd></div>
        <div><dt>MoS ตอนนี้</dt><dd class="${tone(v.mos)}">${formatPct(v.mos)}</dd></div>
      </dl>
      <details class="val-more">
        <summary>ดูวิธีคำนวณ 3 แบบ</summary>
        <dl class="val-methods">
          <div><dt>DCF จากกำไร</dt><dd>${formatMoney(v.dcf, "USD")}</dd></div>
          <div><dt>สูตร Graham</dt><dd>${formatMoney(v.graham, "USD")}</dd></div>
          <div><dt>EPS × P/E ที่เหมาะสม</dt><dd>${formatMoney(v.peValue, "USD")}</dd></div>
          <div><dt>EPS ที่ใช้</dt><dd>${fmtNum(v.eps, 2)}${isNum(v.epsManual) ? " (กรอกเอง)" : ""}</dd></div>
          <div><dt>การเติบโต 5 ปีแรก</dt><dd>${formatPct(v.growth)}</dd></div>
        </dl>
      </details>
      ${sig.detail ? `<p class="val-note">${escapeHtml(sig.detail)}</p>` : ""}
      ${roicLine(v)}
      ${actions}
    </article>`;
}

/* =========================================================
   RENDER: LEDGER
   ========================================================= */
function renderLedger() {
  const all = state.data.ledger;
  const q = state.ledgerSearch.toLowerCase();
  const list = all
    .filter((t) => !q || t.ticker.toLowerCase().includes(q) || t.note.toLowerCase().includes(q))
    .sort((a, b) => (b.dateMs || 0) - (a.dateMs || 0) || b.order - a.order); // ล่าสุดก่อน

  const buys = list.filter((t) => !t.isSell);
  const sells = list.filter((t) => t.isSell);
  const sumBuy = buys.reduce((s, t) => s + (isNum(t.amount) ? Math.abs(t.amount) : 0), 0);
  const sumSell = sells.reduce((s, t) => s + (isNum(t.amount) ? Math.abs(t.amount) : 0), 0);
  const fees = list.reduce((s, t) => s + (t.fee || 0), 0);
  const tickers = new Set(list.map((t) => t.ticker)).size;

  els.ledgerSummary.innerHTML = `
    <div class="stat-box"><span>รายการ</span><b>${list.length}</b><small>${tickers} ตัว</small></div>
    <div class="stat-box"><span>ซื้อรวม</span><b>${money(sumBuy).main}</b><small>${buys.length} ครั้ง</small></div>
    <div class="stat-box"><span>ขายรวม</span><b>${money(sumSell).main}</b><small>${sells.length} ครั้ง</small></div>
    <div class="stat-box"><span>ค่าธรรมเนียม</span><b>${money(fees).main}</b><small>รวมทุกครั้ง</small></div>`;

  els.ledgerEmpty.hidden = list.length > 0;
  els.ledgerList.hidden = list.length === 0;
  const groupOf = (ticker) => (state.data.holdings.find((h) => h.ticker === ticker) || {}).group;

  els.ledgerList.innerHTML = list.map((t) => {
    const m = money(t.amount === null ? null : Math.abs(t.amount));
    const canEdit = isNum(t.row);
    const rowAttr = canEdit ? `data-row="${t.row}"` : `disabled title="รีเฟรชหน้าเว็บก่อนแก้ไข"`;
    return `
      <div class="ledger-row" style="--c:${colorOf(groupOf(t.ticker))}">
        ${avatar(t.ticker, groupOf(t.ticker))}
        <span class="asset-row__id">
          <span class="asset-row__name">${escapeHtml(t.ticker)} <span class="side ${t.isSell ? "side--sell" : "side--buy"}">${escapeHtml(t.side)}</span></span>
          <span class="asset-row__category">${privShares(t.qty)} หุ้น @ ${formatMoney(t.price, "USD")}${t.dateText ? ` · ${escapeHtml(t.dateText)}` : ""}</span>
          ${/^DR\b/i.test(t.note) ? `<span class="dr-badge">DR</span>` : ""}
          ${t.note ? `<span class="ledger-note">${escapeHtml(t.note)}</span>` : ""}
        </span>
        <span class="asset-row__figures">
          <span class="asset-row__value ${t.isSell ? "is-gain" : ""}">${t.isSell && !state.hide ? "+" : ""}${m.main}</span>
          ${t.fee && !state.hide ? `<span class="asset-row__hint">ค่าธรรมเนียม ${formatMoney(t.fee, "USD")}</span>` : `<span class="asset-row__hint">${m.hint}</span>`}
        </span>
        <span class="row-actions edit-only">
          <button type="button" class="icon-mini" data-act="trade-edit" ${rowAttr} aria-label="แก้ไขรายการ ${escapeHtml(t.ticker)}">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>
          </button>
          <button type="button" class="icon-mini icon-mini--danger" data-act="trade-delete" ${rowAttr} aria-label="ลบรายการ ${escapeHtml(t.ticker)}">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
          </button>
        </span>
      </div>`;
  }).join("");
}

/* =========================================================
   MASTER RENDER + ROUTER
   ========================================================= */
function renderChrome() {
  document.body.classList.toggle("is-editing", state.edit);
  document.body.classList.toggle("is-private", state.hide);
  els.privacyBtn.setAttribute("aria-pressed", String(state.hide));
  els.privacyBtn.setAttribute("aria-label", state.hide ? "แสดงตัวเลข" : "ซ่อนตัวเลข");
  els.privacyBtn.title = state.hide ? "แสดงตัวเลข" : "ซ่อนตัวเลข";
  els.editBtn.setAttribute("aria-pressed", String(state.edit));
  els.editBar.hidden = !state.edit;
  els.currencySeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.cur === state.cur)));
  els.currencySeg.classList.toggle("is-disabled", fxRate() === null);
}

function renderAll() {
  renderChrome();
  if (!state.data) return;
  els.goalCard.hidden = false;
  els.allocCard.hidden = false;
  renderHero();
  renderGoal();
  renderAllocation();
  renderNextBuy();
  renderDividends();
  renderMovers();
  renderHoldings();
  renderValuation();
  renderLedger();
  renderUpdated();
}

function setView(view) {
  state.view = VIEWS.includes(view) ? view : "overview";
  document.querySelectorAll(".view").forEach((s) => { s.hidden = s.dataset.view !== state.view; });
  document.querySelectorAll(".tab").forEach((t) => {
    if (t.dataset.view === state.view) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
  if (state.view === "overview") requestAnimationFrame(drawAllocChart);
}

function route() {
  setView(location.hash.replace("#", ""));
  window.scrollTo({ top: 0, behavior: "auto" });
}

/* =========================================================
   EDIT MODE — เขียนข้อมูลกลับไปที่ชีตผ่าน Apps Script (Code.gs)
   การอ่านยังเป็น gviz ตามเดิม ส่วนการเขียนต้องมีรหัสแก้ไขที่ตั้งไว้ใน Apps Script
   ========================================================= */
function editCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(EDIT_STORE) || "{}");
    return { apiUrl: c.apiUrl || CONFIG.API_URL || "", key: c.key || "" };
  } catch (e) {
    return { apiUrl: CONFIG.API_URL || "", key: "" };
  }
}
function saveEditCfg(cfg) {
  try { localStorage.setItem(EDIT_STORE, JSON.stringify(cfg)); } catch (e) { /* ignore */ }
}

async function api(action, data, cfgOverride) {
  const cfg = cfgOverride || editCfg();
  if (!cfg.apiUrl || !cfg.key) throw new Error("ยังไม่ได้ตั้งค่าการเชื่อมต่อสำหรับแก้ไข");
  let res;
  try {
    res = await fetch(cfg.apiUrl, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" }, // text/plain เลี่ยง CORS preflight
      body: JSON.stringify({ key: cfg.key, action, data }),
    });
  } catch (err) {
    throw new Error("เชื่อมต่อ Apps Script ไม่ได้ ตรวจ URL และการตั้งค่า Who has access: Anyone");
  }
  if (!res.ok) throw new Error(`Apps Script ตอบกลับ HTTP ${res.status} (URL อาจผิดหรือ deployment ถูกลบ)`);
  let json;
  try { json = await res.json(); } catch (e) { throw new Error("Apps Script ตอบกลับไม่ใช่ข้อมูล JSON ตรวจว่าวางโค้ด Code.gs ล่าสุดแล้ว"); }
  if (!json.ok) {
    const err = new Error(json.error || "บันทึกไม่สำเร็จ");
    err.code = json.code;
    throw err;
  }
  return json.result;
}

let toastTimer = null;
function toast(msg, kind = "ok") {
  els.toast.textContent = msg;
  els.toast.className = `toast toast--${kind}`;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 3200);
}

let dlgSubmitHandler = null;
function openDialog({ title, body, submitLabel = "บันทึก", danger = false, onSubmit, onOpen }) {
  els.dlgTitle.textContent = title;
  els.dlgBody.innerHTML = body;
  els.dlgError.hidden = true;
  els.dlgSubmit.textContent = submitLabel;
  els.dlgSubmit.disabled = false;
  els.dlgSubmit.classList.toggle("btn--danger", danger);
  els.dlgSubmit.classList.toggle("btn--primary", !danger);
  dlgSubmitHandler = onSubmit;
  if (typeof els.dlg.showModal === "function") els.dlg.showModal();
  else els.dlg.setAttribute("open", "");
  if (onOpen) onOpen(els.dlgBody);
  const first = els.dlgBody.querySelector("input:not([type=hidden]):not([readonly]), select, textarea");
  if (first) setTimeout(() => first.focus(), 30);
}
function closeDialog() {
  if (typeof els.dlg.close === "function") els.dlg.close();
  else els.dlg.removeAttribute("open");
  dlgSubmitHandler = null;
}
function dlgFail(msg) {
  els.dlgError.textContent = msg;
  els.dlgError.hidden = false;
}

els.dlgForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!dlgSubmitHandler) return;
  if (!els.dlgForm.reportValidity()) return;
  const label = els.dlgSubmit.textContent;
  els.dlgSubmit.disabled = true;
  els.dlgSubmit.textContent = "กำลังบันทึก…";
  els.dlgError.hidden = true;
  try {
    const fd = Object.fromEntries(new FormData(els.dlgForm).entries());
    const msg = await dlgSubmitHandler(fd);
    closeDialog();
    if (msg !== false) {
      toast(msg || "บันทึกลงชีตแล้ว กำลังอัปเดตข้อมูล…");
      await sleep(900);
      load();
    }
  } catch (err) {
    if (err.code === "unauthorized") {
      const cfg = editCfg();
      saveEditCfg({ apiUrl: cfg.apiUrl, key: "" });
    }
    dlgFail(err.message || "บันทึกไม่สำเร็จ");
    els.dlgSubmit.disabled = false;
    els.dlgSubmit.textContent = label;
  }
});
els.dlg.addEventListener("click", (e) => {
  if (e.target.closest("[data-close]") || e.target === els.dlg) closeDialog();
});

// ---------- field builders ----------
const field = (label, input, hint = "") =>
  `<label class="field"><span class="field__label">${label}</span>${input}${hint ? `<span class="field__hint">${hint}</span>` : ""}</label>`;
const pctVal = (r) => (isNum(r) ? String(Math.round(r * 10000) / 100) : "");
const numOrBlank = (s) => (String(s ?? "").trim() === "" ? "" : Number(s));
function groupOptions() {
  const names = new Set(GROUP_ORDER.concat(state.data ? state.data.groups.map((g) => g.name) : []));
  return [...names].map((g) => `<option value="${escapeHtml(g)}"></option>`).join("");
}
function holdingOptions(selected) {
  return state.data.holdings
    .map((h) => `<option value="${escapeHtml(h.ticker)}" ${h.ticker === selected ? "selected" : ""}>${escapeHtml(h.ticker)} · ${escapeHtml(h.group)}</option>`)
    .join("");
}

// ---------- forms ----------
function openSetup() {
  const cfg = editCfg();
  openDialog({
    title: "ตั้งค่าการแก้ไขข้อมูล",
    submitLabel: "ทดสอบและบันทึก",
    body: `
      <p class="dlg-text">ใช้ครั้งแรกบนเครื่องนี้ ต้องติดตั้ง Apps Script ในชีตก่อน 1 ครั้ง แล้วนำ URL กับรหัสแก้ไขมาใส่ด้านล่าง (เว็บจำไว้เฉพาะเบราว์เซอร์นี้)</p>
      <details class="dlg-steps">
        <summary>วิธีติดตั้ง Apps Script</summary>
        <ol>
          <li>เปิด <a href="${SHEET_URL}" target="_blank" rel="noopener">Google Sheet</a> → Extensions → Apps Script</li>
          <li>วางโค้ดจากไฟล์ <a href="https://github.com/noppawit1480-byte/investment-ledger/blob/main/Code.gs" target="_blank" rel="noopener">Code.gs</a> แทนโค้ดเดิมทั้งหมด</li>
          <li>แก้รหัสในฟังก์ชัน <code>setEditKey</code> → เลือก setEditKey → กด ▶ Run → Allow</li>
          <li>Deploy → New deployment → Web app · Execute as: <b>Me</b> · Who has access: <b>Anyone</b> → Deploy</li>
          <li>คัดลอก Web app URL มาวางด้านล่าง</li>
        </ol>
      </details>
      ${field("Web app URL", `<input name="apiUrl" type="url" required placeholder="https://script.google.com/macros/s/…/exec" value="${escapeHtml(cfg.apiUrl)}" autocomplete="off">`)}
      ${field("รหัสแก้ไข", `<input name="key" type="password" required minlength="8" value="${escapeHtml(cfg.key)}" autocomplete="current-password">`, "รหัสเดียวกับที่ตั้งใน setEditKey")}
      ${cfg.key ? `<button type="button" class="link-btn link-btn--muted" data-act="forget-edit">ลบการตั้งค่าบนเครื่องนี้</button>` : ""}`,
    onSubmit: async (fd) => {
      const next = { apiUrl: fd.apiUrl.trim(), key: fd.key };
      if (!/^https:\/\/script\.google(usercontent)?\.com\//.test(next.apiUrl)) throw new Error("URL ต้องขึ้นต้นด้วย https://script.google.com/");
      await api("ping", {}, next);
      saveEditCfg(next);
      state.edit = true;
      savePrefs();
      renderAll();
      toast("เชื่อมต่อสำเร็จ เปิดโหมดแก้ไขแล้ว");
      return false;
    },
  });
}

function openHoldingForm(h) {
  const isNew = !h;
  const others = state.data.holdings.filter((x) => !h || x.ticker !== h.ticker).reduce((s, x) => s + (x.targetW || 0), 0);
  openDialog({
    title: isNew ? "เพิ่มหุ้น/กองทุน" : `แก้ไข ${h.ticker}`,
    body: `
      <div class="field-row">
        ${field("Ticker", `<input name="ticker" required maxlength="12" pattern="[A-Za-z0-9][A-Za-z0-9.\\-]{0,11}" value="${escapeHtml(h ? h.ticker : "")}" autocapitalize="characters" autocomplete="off" placeholder="เช่น MSFT">`)}
        ${field("กลุ่ม", `<input name="group" required list="groupList" maxlength="40" value="${escapeHtml(h ? h.group : "")}" placeholder="เลือกหรือพิมพ์ใหม่"><datalist id="groupList">${groupOptions()}</datalist>`)}
      </div>
      ${field("สัดส่วนเป้าหมาย (%)", `<input name="targetPct" type="number" required min="0" max="100" step="0.1" inputmode="decimal" value="${pctVal(h ? h.targetW : null)}">`, `<span id="targetSum"></span>`)}
      ${field("รหัสดึงราคา (Google Finance)", `<input name="symbol" maxlength="30" value="${escapeHtml(h ? h.symbol : "")}" placeholder="เว้นว่าง = ใช้ Ticker" autocomplete="off">`, "ถ้าราคาไม่ขึ้น ใส่ชื่อตลาดนำหน้า เช่น NASDAQ:QQQM, BATS:SPYI")}
      ${field("โลโก้ (ไม่บังคับ)", `<input name="logo" maxlength="300" value="${escapeHtml(h ? h.logo : "")}" placeholder="เช่น microsoft.com หรือลิงก์รูป" autocomplete="off">`, "เว้นว่างได้ เว็บจะหาโลโก้จาก Ticker เอง")}
      ${field("DR ในไทย (ไม่บังคับ)", `<input name="dr" maxlength="200" value="${escapeHtml(h && h.dr ? h.dr.join(", ") : "")}" placeholder="เช่น NVDA80, NVDA01" autocapitalize="characters" autocomplete="off">`, "คั่นหลายตัวด้วยจุลภาค ตัวแรกจะแสดงเป็นตัวหลัก")}
      <div class="field-row">
        ${field("ความถี่ปันผล", `<select name="divFreq">${DIV_FREQS.map((f) => `<option ${(h && h.divFreq ? h.divFreq : "ไม่จ่าย") === f ? "selected" : ""}>${f}</option>`).join("")}</select>`)}
        ${field("ปันผลต่อหุ้นต่อปี (USD)", `<input name="dps" type="number" min="0" step="any" inputmode="decimal" value="${h && isNum(h.dps) ? h.dps : 0}">`)}
      </div>
      ${isNew ? `<label class="check"><input type="checkbox" name="addValuation" value="1"> เพิ่มในหน้าประเมินมูลค่าด้วย (เหมาะกับหุ้นรายตัว)</label>` : ""}
      ${!isNew && h.ticker ? `<p class="field__hint">ถ้าเปลี่ยน Ticker เว็บจะเปลี่ยนชื่อในแท็บบันทึกและประเมินมูลค่าให้ด้วย</p>` : ""}`,
    onOpen: (root) => {
      const input = root.querySelector("[name=targetPct]");
      const out = root.querySelector("#targetSum");
      const upd = () => {
        const total = others + (Number(input.value) || 0) / 100;
        out.textContent = `รวมเป้าหมายทั้งพอร์ตจะเป็น ${formatPct(total)}${Math.abs(total - 1) > 0.0005 ? " (ควรรวมได้ 100%)" : " ✓"}`;
        out.classList.toggle("is-warn", Math.abs(total - 1) > 0.0005);
      };
      input.addEventListener("input", upd);
      upd();
      const g = root.querySelector("[name=group]");
      const chk = root.querySelector("[name=addValuation]");
      if (chk) g.addEventListener("input", () => { chk.checked = g.value.trim() === "หุ้นรายตัว"; });
    },
    onSubmit: async (fd) => {
      const data = {
        ticker: fd.ticker.trim().toUpperCase(),
        group: fd.group.trim(),
        targetW: Number(fd.targetPct) / 100,
        symbol: fd.symbol.trim(),
        logo: fd.logo.trim(),
        dr: drSymbols(fd.dr).join(", "),
        divFreq: fd.divFreq,
        dps: fd.divFreq === "ไม่จ่าย" ? 0 : Number(fd.dps) || 0,
      };
      if (isNew) {
        data.addValuation = fd.addValuation === "1";
        await api("holding.add", data);
        state.openTicker = data.ticker;
        return `เพิ่ม ${data.ticker} แล้ว ราคาอาจใช้เวลาสักครู่กว่าจะขึ้น`;
      }
      data.original = h.ticker;
      await api("holding.update", data);
      state.openTicker = data.ticker;
      logoState.delete(h.ticker);
      logoState.delete(data.ticker);
      return `บันทึก ${data.ticker} แล้ว`;
    },
  });
}

function openHoldingDelete(h) {
  const trades = state.data.ledger.filter((t) => t.ticker === h.ticker).length;
  const inVal = state.data.valuation.rows.some((v) => v.ticker === h.ticker);
  openDialog({
    title: `ลบ ${h.ticker} ออกจากพอร์ต?`,
    submitLabel: "ลบ",
    danger: true,
    body: `
      <p class="dlg-text">แถวของ ${escapeHtml(h.ticker)} ในแท็บพอร์ตจะถูกลบ ยอดรวมและกราฟจะคำนวณใหม่ (ย้อนกลับได้จาก File → Version history ในชีต)</p>
      ${trades ? `<label class="check"><input type="checkbox" name="deleteTrades" value="1"> ลบประวัติซื้อขายของ ${escapeHtml(h.ticker)} ด้วย (${trades} รายการ)</label>` : ""}
      ${inVal ? `<label class="check"><input type="checkbox" name="deleteValuation" value="1" checked> นำออกจากหน้าประเมินมูลค่าด้วย</label>` : ""}`,
    onSubmit: async (fd) => {
      await api("holding.delete", { ticker: h.ticker, deleteTrades: fd.deleteTrades === "1", deleteValuation: fd.deleteValuation === "1" });
      state.openTicker = null;
      return `ลบ ${h.ticker} แล้ว`;
    },
  });
}

function openTradeForm(t, presetTicker) {
  const isNew = !t;
  if (!state.data.holdings.length) { toast("ต้องเพิ่มหุ้นในพอร์ตก่อน", "warn"); return; }
  const ticker = t ? t.ticker : presetTicker || state.data.holdings[0].ticker;
  const h = state.data.holdings.find((x) => x.ticker === ticker);
  const side = t ? t.side : "ซื้อ";
  const viaDR = !!(t && /^DR\b/i.test(t.note || ""));
  openDialog({
    title: isNew ? "บันทึกการซื้อ/ขาย" : `แก้ไขรายการ ${t.ticker}`,
    body: `
      <div class="seg seg--wide" role="radiogroup" aria-label="ประเภท">
        <label><input type="radio" name="side" value="ซื้อ" ${side !== "ขาย" ? "checked" : ""}><span>ซื้อ</span></label>
        <label><input type="radio" name="side" value="ขาย" ${side === "ขาย" ? "checked" : ""}><span>ขาย</span></label>
      </div>
      <div class="seg seg--wide" role="radiogroup" aria-label="ช่องทาง">
        <label><input type="radio" name="via" value="us" ${viaDR ? "" : "checked"}><span>บัญชีหุ้นสหรัฐ</span></label>
        <label><input type="radio" name="via" value="dr" ${viaDR ? "checked" : ""}><span>DR ในไทย</span></label>
      </div>
      <div class="field-row">
        ${field("Ticker", `<select name="ticker" required>${holdingOptions(ticker)}</select>`)}
        ${field("วันที่", `<input name="date" type="date" value="${t ? isoFromMs(t.dateMs) : todayISO()}">`)}
      </div>
      <div class="field-row">
        ${field("ราคาต่อหุ้น (USD)", `<input name="price" type="number" required min="0" step="any" inputmode="decimal" value="${t && isNum(t.price) ? t.price : h && !h.priceMissing ? h.price : ""}">`)}
        ${field("จำนวนเงิน (USD)", `<input name="amount" type="number" min="0" step="any" inputmode="decimal" value="${t && isNum(t.qty) && isNum(t.price) ? Math.round(t.qty * t.price * 100) / 100 : ""}" placeholder="ไม่บังคับ">`)}
      </div>
      <div class="field-row">
        ${field("จำนวนหุ้น", `<input name="qty" type="number" required min="0" step="any" inputmode="decimal" value="${t && isNum(t.qty) ? t.qty : ""}">`, "ใส่จำนวนเงินแทนได้ ระบบคำนวณหุ้นให้")}
        ${field("ค่าธรรมเนียม (USD)", `<input name="fee" type="number" min="0" step="any" inputmode="decimal" value="${t && t.fee ? t.fee : 0}">`)}
      </div>
      <div class="dr-fields" ${viaDR ? "" : "hidden"}>
        <div class="field-row">
          ${field("DR ที่ซื้อ", `<select name="drSym"></select>`)}
          ${field("เงินที่จ่าย (บาท)", `<input name="amountTHB" type="number" min="0" step="any" inputmode="decimal" placeholder="รวมค่าธรรมเนียม">`)}
        </div>
        ${field("อัตราแลกเปลี่ยน (บาท/USD)", `<input name="drRate" type="number" min="1" step="0.01" inputmode="decimal" value="${fxRate() || ""}">`, "เว็บแปลงเป็นจำนวนหุ้นอ้างอิงจากราคาหุ้นต้นทางด้านบน ไม่ต้องใช้อัตราแปลงสภาพของ DR")}
      </div>
      ${field("หมายเหตุ", `<input name="note" maxlength="300" value="${escapeHtml(t ? t.note : "")}" placeholder="เช่น DCA ธ.ค.">`)}
      <p class="calc-line" id="tradeCalc"></p>`,
    onOpen: (root) => {
      const q = (n) => root.querySelector(`[name=${n}]`);
      const out = root.querySelector("#tradeCalc");
      const show = () => {
        const qty = Number(q("qty").value), price = Number(q("price").value), fee = Number(q("fee").value) || 0;
        out.textContent = qty > 0 && price > 0 ? `รวม ${formatMoney(qty * price + (q("side") && root.querySelector("[name=side]:checked").value === "ขาย" ? -fee : fee), "USD")}` : "";
      };
      const fromAmount = () => {
        const amount = Number(q("amount").value), price = Number(q("price").value);
        if (amount > 0 && price > 0) q("qty").value = String(Math.round((amount / price) * 1e7) / 1e7);
        show();
      };
      q("amount").addEventListener("input", fromAmount);
      q("price").addEventListener("input", () => (Number(q("amount").value) > 0 ? fromAmount() : show()));
      q("qty").addEventListener("input", () => { q("amount").value = ""; show(); });
      q("fee").addEventListener("input", show);
      root.querySelectorAll("[name=side]").forEach((r) => r.addEventListener("change", show));
      // ซื้อผ่าน DR: แปลงเงินบาทเป็น USD แล้วคิดเป็นจำนวนหุ้นอ้างอิง
      const drBox = root.querySelector(".dr-fields");
      const via = () => root.querySelector("[name=via]:checked").value;
      const fillDR = () => {
        const hh = state.data.holdings.find((x) => x.ticker === q("ticker").value);
        const list = (hh && hh.dr) || [];
        const noteSym = ((t && t.note) || "").match(/^DR\s+([A-Z0-9]+)/i);
        const keep = noteSym ? noteSym[1].toUpperCase() : q("drSym").value;
        q("drSym").innerHTML = list.length
          ? list.map((s) => `<option value="${escapeHtml(s)}" ${s === keep ? "selected" : ""}>${escapeHtml(s)}</option>`).join("")
          : `<option value="">(ยังไม่มี DR ของตัวนี้)</option>`;
      };
      const fromTHB = () => {
        const thb = Number(q("amountTHB").value), rate = Number(q("drRate").value);
        if (thb > 0 && rate > 0) {
          q("amount").value = String(Math.round((thb / rate) * 100) / 100);
          q("fee").value = 0;
          fromAmount();
        }
      };
      const setVia = () => {
        const dr = via() === "dr";
        drBox.hidden = !dr;
        q("fee").closest(".field").hidden = dr;
        if (dr) fillDR();
      };
      root.querySelectorAll("[name=via]").forEach((r) => r.addEventListener("change", setVia));
      q("amountTHB").addEventListener("input", fromTHB);
      q("drRate").addEventListener("input", fromTHB);
      q("ticker").addEventListener("change", () => {
        const hh = state.data.holdings.find((x) => x.ticker === q("ticker").value);
        if (isNew && hh && !hh.priceMissing) { q("price").value = hh.price; fromAmount(); }
        if (via() === "dr") { fillDR(); fromTHB(); }
      });
      q("price").addEventListener("input", () => { if (via() === "dr" && Number(q("amountTHB").value) > 0) fromTHB(); });
      setVia();
      show();
    },
    onSubmit: async (fd) => {
      const data = {
        side: fd.side,
        ticker: fd.ticker,
        date: fd.date,
        qty: Number(fd.qty),
        price: Number(fd.price),
        fee: Number(fd.fee) || 0,
        note: fd.note.trim(),
      };
      if (fd.via === "dr") {
        // หมายเหตุขึ้นต้นด้วย "DR ชื่อDR" เพื่อแยกว่าซื้อผ่านช่องทางไหน
        const sym = (fd.drSym || "").trim();
        const rest = data.note.replace(/^DR(\s+[A-Z0-9]+)?\s*[·:-]?\s*/i, "");
        data.note = (`DR ${sym}`.trim() + (rest ? ` · ${rest}` : "")).slice(0, 300);
        data.fee = 0;
      } else {
        data.note = data.note.replace(/^DR(\s+[A-Z0-9]+)?\s*[·:-]?\s*/i, "");
      }
      if (!(data.qty > 0)) throw new Error("จำนวนหุ้นต้องมากกว่า 0");
      if (isNew) {
        await api("trade.add", data);
        return `บันทึกการ${data.side} ${data.ticker} แล้ว`;
      }
      await api("trade.update", { ...data, row: t.row, expect: { ticker: t.ticker } });
      return "แก้ไขรายการแล้ว";
    },
  });
}

function openTradeDelete(t) {
  openDialog({
    title: "ลบรายการนี้?",
    submitLabel: "ลบ",
    danger: true,
    body: `<p class="dlg-text">${escapeHtml(t.side)} ${escapeHtml(t.ticker)} ${privShares(t.qty)} หุ้น @ ${formatMoney(t.price, "USD")}${t.dateText ? ` · ${escapeHtml(t.dateText)}` : ""}<br>จำนวนหุ้นและต้นทุนในพอร์ตจะคำนวณใหม่</p>`,
    onSubmit: async () => {
      await api("trade.delete", { row: t.row, expect: { ticker: t.ticker } });
      return "ลบรายการแล้ว";
    },
  });
}

function openValuationForm(v) {
  openDialog({
    title: `ประเมินมูลค่า ${v.ticker}`,
    body: `
      <div class="field-row">
        ${field("การเติบโตกำไร 5 ปีแรก (%)", `<input name="growthPct" type="number" required min="-50" max="100" step="0.5" inputmode="decimal" value="${pctVal(v.growth)}">`)}
        ${field("P/E ที่เหมาะสม", `<input name="fairPE" type="number" required min="1" max="500" step="0.5" inputmode="decimal" value="${isNum(v.fairPE) ? v.fairPE : ""}">`)}
      </div>
      ${field("EPS กรอกเอง (ไม่บังคับ)", `<input name="epsManual" type="number" step="any" inputmode="decimal" value="${isNum(v.epsManual) ? v.epsManual : ""}" placeholder="เว้นว่าง = ใช้ EPS จาก Google Finance">`, `EPS จาก Google Finance ตอนนี้: ${fmtNum(v.epsAuto, 2)} · หุ้นวัฏจักรควรใส่ EPS เฉลี่ยหลายปี`)}
      ${field("ROIC 12 เดือนล่าสุด (%)", `<input name="roicPct" type="number" min="-1000" max="1000" step="0.01" inputmode="decimal" value="${pctVal(v.roic)}" placeholder="เว้นว่าง = ไม่มีข้อมูล">`, "Google Finance ไม่มี ROIC ดูได้จาก stockanalysis.com → Statistics แล้วอัปเดตหลังงบออก")}`,
    onSubmit: async (fd) => {
      const roic = numOrBlank(fd.roicPct);
      await api("valuation.update", {
        ticker: v.ticker,
        growth: Number(fd.growthPct) / 100,
        fairPE: Number(fd.fairPE),
        epsManual: numOrBlank(fd.epsManual),
        roic: roic === "" ? "" : roic / 100,
      });
      return `บันทึกสมมติฐานของ ${v.ticker} แล้ว`;
    },
  });
}

function openValuationAdd() {
  const existing = new Set(state.data.valuation.rows.map((v) => v.ticker));
  const options = state.data.holdings.filter((h) => !existing.has(h.ticker));
  if (!options.length) { toast("หุ้นทุกตัวในพอร์ตอยู่ในหน้าประเมินมูลค่าแล้ว", "warn"); return; }
  openDialog({
    title: "เพิ่มหุ้นที่จะประเมินมูลค่า",
    body: `
      ${field("Ticker", `<select name="ticker" required>${options.map((h) => `<option value="${escapeHtml(h.ticker)}">${escapeHtml(h.ticker)} · ${escapeHtml(h.group)}</option>`).join("")}</select>`, "การประเมินด้วยกำไรเหมาะกับหุ้นรายตัว ไม่เหมาะกับ ETF")}
      <div class="field-row">
        ${field("การเติบโตกำไร 5 ปีแรก (%)", `<input name="growthPct" type="number" required min="-50" max="100" step="0.5" value="10">`)}
        ${field("P/E ที่เหมาะสม", `<input name="fairPE" type="number" required min="1" max="500" step="0.5" value="20">`)}
      </div>`,
    onSubmit: async (fd) => {
      await api("valuation.add", { ticker: fd.ticker, growth: Number(fd.growthPct) / 100, fairPE: Number(fd.fairPE) });
      return `เพิ่ม ${fd.ticker} ในหน้าประเมินมูลค่าแล้ว`;
    },
  });
}

function openValuationDelete(v) {
  openDialog({
    title: `นำ ${v.ticker} ออกจากการประเมิน?`,
    submitLabel: "นำออก",
    danger: true,
    body: `<p class="dlg-text">ลบแถว ${escapeHtml(v.ticker)} ในแท็บประเมินมูลค่า หุ้นในพอร์ตไม่ถูกลบ</p>`,
    onSubmit: async () => {
      await api("valuation.delete", { ticker: v.ticker });
      return `นำ ${v.ticker} ออกแล้ว`;
    },
  });
}

function openAssumptionsForm() {
  const a = state.data.valuation.assumptions;
  openDialog({
    title: "สมมติฐานการประเมินมูลค่า",
    body: `
      <div class="field-row">
        ${field("Discount rate (%)", `<input name="discount" type="number" required min="1" max="100" step="0.1" value="${pctVal(a.discount)}">`, "ผลตอบแทนที่ต้องการต่อปี")}
        ${field("เติบโตระยะยาว (%)", `<input name="terminal" type="number" required min="-5" max="20" step="0.1" value="${pctVal(a.terminal)}">`, "หลังปีที่ 5")}
      </div>
      <div class="field-row">
        ${field("Margin of Safety (%)", `<input name="mos" type="number" required min="0" max="90" step="1" value="${pctVal(a.mos)}">`)}
        ${field("ผลตอบแทนหุ้นกู้ AAA (%)", `<input name="aaa" type="number" required min="0.1" max="100" step="0.1" value="${pctVal(a.aaa)}">`, "ใช้ในสูตร Graham")}
      </div>`,
    onSubmit: async (fd) => {
      await api("assumptions.update", {
        discount: Number(fd.discount) / 100,
        terminal: Number(fd.terminal) / 100,
        mos: Number(fd.mos) / 100,
        aaa: Number(fd.aaa) / 100,
      });
      return "บันทึกสมมติฐานแล้ว";
    },
  });
}

function openSettingsForm() {
  const s = state.data.summary;
  openDialog({
    title: "เป้าหมายและอัตราแลกเปลี่ยน",
    body: `
      ${field("ทุนเป้าหมาย (บาท)", `<input name="targetTHB" type="number" required min="1" step="any" inputmode="decimal" value="${isNum(s.targetTHB) ? s.targetTHB : ""}">`)}
      ${s.rateLive ? `
      <p class="calc-line">เรทตอนนี้ 1 USD = <b>${fmtNum(s.rate, 2)}</b> บาท ดึงจาก Google Finance อัตโนมัติ (ล่าช้าได้ไม่เกินราว 20 นาที)</p>
      <div class="field-row">
        ${field("ส่วนต่างเรท Dime (บาท)", `<input name="spread" type="number" min="-10" max="10" step="0.01" inputmode="decimal" value="${isNum(s.spread) ? s.spread : 0}">`, "บวกเพิ่มจากเรทตลาด ให้ใกล้เรทซื้อในแอป Dime เช่น 0.10")}
        ${field("เรทสำรอง (บาท/USD)", `<input name="fallbackRate" type="number" min="1" max="1000" step="0.01" inputmode="decimal" value="${isNum(s.fallbackRate) ? s.fallbackRate : ""}">`, "ใช้เมื่อดึงเรทเรียลไทม์ไม่ได้")}
      </div>` : field("อัตราแลกเปลี่ยน Dime (บาท/USD)", `<input name="rate" type="number" required min="1" max="1000" step="0.01" inputmode="decimal" value="${isNum(s.rate) ? s.rate : ""}">`, "ดูเรทล่าสุดได้ในแอป Dime")}`,
    onSubmit: async (fd) => {
      const data = { targetTHB: Number(fd.targetTHB) };
      if (s.rateLive) {
        data.spread = Number(fd.spread) || 0;
        if (String(fd.fallbackRate || "").trim()) data.fallbackRate = Number(fd.fallbackRate);
      } else {
        data.rate = Number(fd.rate);
      }
      await api("settings.update", data);
      return "บันทึกเป้าหมาย/เรทแล้ว";
    },
  });
}

const findHolding = (t) => state.data.holdings.find((h) => h.ticker === t);
const findValuation = (t) => state.data.valuation.rows.find((v) => v.ticker === t);
const findTrade = (row) => state.data.ledger.find((x) => Number(x.row) === Number(row));

const ACT = {
  "holding-add": () => openHoldingForm(null),
  "holding-edit": (b) => { const h = findHolding(b.dataset.ticker); if (h) openHoldingForm(h); },
  "holding-delete": (b) => { const h = findHolding(b.dataset.ticker); if (h) openHoldingDelete(h); },
  "trade-add": (b) => openTradeForm(null, b.dataset.ticker),
  "trade-edit": (b) => { const t = findTrade(b.dataset.row); if (t) openTradeForm(t); },
  "trade-delete": (b) => { const t = findTrade(b.dataset.row); if (t) openTradeDelete(t); },
  "valuation-add": () => openValuationAdd(),
  "valuation-edit": (b) => { const v = findValuation(b.dataset.ticker); if (v) openValuationForm(v); },
  "valuation-delete": (b) => { const v = findValuation(b.dataset.ticker); if (v) openValuationDelete(v); },
  "assumptions-edit": () => openAssumptionsForm(),
  "settings": () => openSettingsForm(),
  "edit-setup": () => openSetup(),
  "edit-exit": () => { state.edit = false; savePrefs(); renderChrome(); },
  "forget-edit": () => {
    saveEditCfg({ apiUrl: "", key: "" });
    state.edit = false;
    savePrefs();
    closeDialog();
    renderChrome();
    toast("ลบการตั้งค่าบนเครื่องนี้แล้ว");
  },
};

/* =========================================================
   EVENTS
   ========================================================= */
window.addEventListener("hashchange", route);

els.currencySeg.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-cur]");
  if (!btn || fxRate() === null) return;
  state.cur = btn.dataset.cur;
  savePrefs();
  renderAll();
});

els.privacyBtn.addEventListener("click", () => {
  state.hide = !state.hide;
  savePrefs();
  renderAll();
});

els.editBtn.addEventListener("click", () => {
  const cfg = editCfg();
  if (!cfg.apiUrl || !cfg.key) { openSetup(); return; }
  state.edit = !state.edit;
  savePrefs();
  renderChrome();
  if (state.edit) toast("โหมดแก้ไข: กดปุ่มบนรายการเพื่อเพิ่ม แก้ไข หรือลบ");
});

els.refreshBtn.addEventListener("click", () => load());

document.addEventListener("click", (e) => {
  const actBtn = e.target.closest("[data-act]");
  if (actBtn && ACT[actBtn.dataset.act]) {
    if (!state.data && actBtn.dataset.act !== "edit-setup" && actBtn.dataset.act !== "forget-edit") return;
    e.preventDefault();
    ACT[actBtn.dataset.act](actBtn);
    return;
  }
  const retry = e.target.closest("[data-action='retry']");
  if (retry) {
    load();
    return;
  }
  // ลิงก์จากหน้าภาพรวมไปหน้าสินทรัพย์ แล้วเปิดรายละเอียดตัวนั้นทันที
  const opener = e.target.closest("[data-open]");
  if (opener) {
    state.openTicker = opener.dataset.open;
    state.group = "all";
    state.search = "";
    els.searchInput.value = "";
    if (state.data) renderHoldings();
  }
  const ledgerLink = e.target.closest("[data-ledger]");
  if (ledgerLink) {
    state.ledgerSearch = ledgerLink.dataset.ledger;
    els.ledgerSearch.value = state.ledgerSearch;
    if (state.data) renderLedger();
  }
});

els.groupTabs.addEventListener("click", (e) => {
  const btn = e.target.closest(".pill-tab");
  if (!btn) return;
  state.group = btn.dataset.group;
  state.openTicker = null;
  renderHoldings();
});

els.searchInput.addEventListener("input", (e) => {
  state.search = e.target.value.trim();
  state.openTicker = null;
  if (state.data) renderHoldings();
});

els.sortSelect.addEventListener("change", (e) => {
  state.sort = e.target.value;
  savePrefs();
  if (state.data) renderHoldings();
});

els.assetList.addEventListener("click", (e) => {
  const btn = e.target.closest(".asset-row__main");
  if (!btn) return;
  const ticker = btn.dataset.ticker;
  state.openTicker = state.openTicker === ticker ? null : ticker;
  renderHoldings();
  const again = els.assetList.querySelector(`.asset-row__main[data-ticker="${CSS.escape(ticker)}"]`);
  if (again) again.focus({ preventScroll: true });
});

els.ledgerSearch.addEventListener("input", (e) => {
  state.ledgerSearch = e.target.value.trim();
  if (state.data) renderLedger();
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(drawAllocChart, 150);
});

// ดึงข้อมูลใหม่เมื่อกลับมาที่แท็บหลังจากข้อมูลเก่าเกินรอบ refresh
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (!state.updatedAt || Date.now() - state.updatedAt.getTime() > CONFIG.REFRESH_MS) load();
});
setInterval(() => {
  if (document.visibilityState === "visible" && !els.dlg.open) load();
}, CONFIG.REFRESH_MS);

/* =========================================================
   INIT
   ========================================================= */
(function init() {
  els.sheetLink.href = SHEET_URL;
  loadPrefs();
  renderChrome();
  const cached = loadCache();
  if (cached) {
    state.data = cached.data;
    state.updatedAt = new Date(cached.savedAt);
    state.stale = true;
    renderAll();
  }
  route();
  load();
})();
