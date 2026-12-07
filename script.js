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
};

const SHEET_URL = `https://docs.google.com/spreadsheets/d/${CONFIG.SHEET_ID}/edit`;
const CACHE_KEY = "ledger-cache-v2";
const PREF_KEY = "ledger-prefs-v2";
const VIEWS = ["overview", "holdings", "valuation", "ledger"];

// สีประจำกลุ่ม — CSS ใช้ค่าเดียวกันผ่านตัวแปร --c ที่ JS ใส่ให้ จึงไม่มีทางสีไม่ตรงกัน
const GROUP_ORDER = ["เติบโต", "ปันผล", "หุ้นรายตัว", "ทอง"];
const GROUP_COLOR = { "เติบโต": "#3E8BDB", "ปันผล": "#37D6C4", "หุ้นรายตัว": "#A78BFA", "ทอง": "#F0B94C" };
const EXTRA_COLORS = ["#F472B6", "#FB923C", "#4ADE80", "#94A3B8"];

const state = {
  data: null,
  updatedAt: null,
  stale: false,
  loading: false,
  view: "overview",
  cur: "USD",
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
  banner: $("banner"),
  heroCard: $("heroCard"),
  goalCard: $("goalCard"),
  nextCard: $("nextCard"),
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
  if (showTHB()) return { main: formatMoney(usd * r, "THB", dp), hint: `≈ ${formatMoney(usd, "USD", dp)}` };
  return { main: formatMoney(usd, "USD", dp), hint: r ? `≈ ${formatMoney(usd * r, "THB", dp)}` : "" };
}
function signedMoney(usd, dp = 2) {
  return showTHB() ? formatSignedMoney(usd * fxRate(), "THB", dp) : formatSignedMoney(usd, "USD", dp);
}

/* =========================================================
   GOOGLE SHEETS (gviz) READER
   อ่านชีตตรงจากเบราว์เซอร์ ไม่ต้องมี Apps Script / API key
   เงื่อนไข: ชีตต้องแชร์แบบ "Anyone with the link → Viewer"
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
};

function parseSummary(table) {
  // แถว 2–4 ของแท็บพอร์ต เป็นคู่ "ป้ายชื่อ | ค่า" ในคอลัมน์ A|B, D|E, G|H
  const pairs = {};
  rowsOf(table).forEach((row) => {
    [[0, 1], [3, 4], [6, 7]].forEach(([a, b]) => {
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
  };
}

function parseHoldings(table) {
  const col = mapColumns(table, HOLDING_COLS, CONFIG.TAB_PORTFOLIO);
  const out = [];
  for (const row of rowsOf(table)) {
    const ticker = cellText(pick(row, col.ticker));
    // รายการหุ้นจบที่แถวว่างแรกหรือแถว "รวม"
    if (!ticker || ticker === "รวม") break;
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
    };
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
};

function parseLedger(table) {
  const col = mapColumns(table, LEDGER_COLS, CONFIG.TAB_LEDGER);
  const out = [];
  rowsOf(table).forEach((row, i) => {
    const ticker = cellText(pick(row, col.ticker));
    if (!ticker) return;
    const side = cellText(pick(row, col.side)) || "ซื้อ";
    const isSell = side === "ขาย";
    const qty = cellNum(pick(row, col.qty));
    const price = cellNum(pick(row, col.price));
    const fee = cellNum(pick(row, col.fee)) || 0;
    let amount = cellNum(pick(row, col.netUSD));
    if (!isNum(amount) && isNum(qty) && isNum(price)) amount = isSell ? -(qty * price - fee) : qty * price + fee;
    out.push({
      order: i,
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
};

function parseValuation(table) {
  const col = mapColumns(table, VALUATION_COLS, CONFIG.TAB_VALUATION);
  const out = [];
  for (const row of rowsOf(table)) {
    const ticker = cellText(pick(row, col.ticker));
    if (!ticker) break;
    const n = (k) => cellNum(pick(row, col[k]));
    out.push({
      ticker,
      price: n("price"),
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
    gviz(T.TAB_PORTFOLIO, { range: "A2:H4", headers: 0 }),
    gviz(T.TAB_PORTFOLIO, { range: "A6:P200", headers: 1 }),
    gviz(T.TAB_LEDGER, { query: "select A,B,C,D,E,F,G,H,I", headers: 1 }),
    gviz(T.TAB_VALUATION, { range: "A2:B5", headers: 0 }),
    gviz(T.TAB_VALUATION, { range: "A8:O60", headers: 1 }),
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

  let valuation = { assumptions: {}, rows: [] };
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

  const pl = totalUSD - costUSD;
  return {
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
  } catch (e) { /* storage ปิดอยู่ ใช้ค่าตั้งต้น */ }
}
function savePrefs() {
  try { localStorage.setItem(PREF_KEY, JSON.stringify({ cur: state.cur, sort: state.sort })); } catch (e) { /* ignore */ }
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
function renderHero() {
  const { totals, holdings } = state.data;
  const r = fxRate();
  const big = splitBigNumber(showTHB() ? totals.valueUSD * r : totals.valueUSD);
  const cur = showTHB() ? "THB" : "USD";
  const altLine = showTHB()
    ? `≈ ${formatMoney(totals.valueUSD, "USD")}`
    : r ? `≈ ${formatMoney(totals.valueUSD * r, "THB")}` : "";
  const fxLine = r ? `<span class="hero-fx">1 USD = ${fmtNum(r, 2)} THB</span>` : "";
  const missing = holdings.filter((h) => h.priceMissing && h.shares > 0);

  els.heroCard.innerHTML = `
    <p class="hero-label">มูลค่าพอร์ตทั้งหมด</p>
    <div class="hero-number">
      <span class="hero-number__int">${big.sign}${big.int}</span><span class="hero-number__dec">${big.dec}</span><span class="hero-number__cur">${cur}</span>
    </div>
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
      <span class="chip chip--accent">${formatPct(progress)}</span>
    </header>
    <div class="goal-amount">
      <strong>${fmtNum(invested, 0)}</strong>
      <span>/ ${formatMoney(s.targetTHB, "THB", 0)}</span>
    </div>
    <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct.toFixed(1)}" aria-label="ความคืบหน้าสู่เป้าหมาย">
      <span style="width:${pct}%"></span>
      <i style="left:25%"></i><i style="left:50%"></i><i style="left:75%"></i>
    </div>
    <div class="mini-stats">
      <div><span>ลงทุนแล้ว</span><b>${formatMoney(invested, "THB", 0)}</b></div>
      <div><span>เหลืออีก</span><b>${formatMoney(remaining, "THB", 0)}</b></div>
      ${isNum(s.targetUSD) ? `<div><span>เป้าหมายเป็น USD</span><b>${formatMoney(s.targetUSD, "USD", 0)}</b></div>` : ""}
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
    <span class="donut-center__sub">ของ ${money(totals.valueUSD, 0).main}</span>`;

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
      </li>`;
  }).join("");
}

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
            <span class="asset-avatar asset-avatar--sm" style="--c:${colorOf(h.group)}">${escapeHtml(initials(h.ticker))}</span>
            <span class="rank-id">
              <span class="rank-name">${escapeHtml(h.ticker)}</span>
              <span class="rank-sub">${formatPct(h.actualW)} → เป้า ${formatPct(h.targetW)}</span>
            </span>
            <span class="rank-fig">
              <span class="chip chip--under">ขาด ${formatPct(h.gap)}</span>
              ${isNum(h.remainingTHB) ? `<span class="rank-hint">เหลือ ${formatMoney(h.remainingTHB, "THB", 0)}</span>` : ""}
            </span>
          </a>
        </li>`).join("")}
    </ul>`;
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
        <span class="asset-avatar asset-avatar--sm" style="--c:${colorOf(h.group)}">${escapeHtml(initials(h.ticker))}</span>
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
          <span class="asset-avatar">${escapeHtml(initials(h.ticker))}</span>
          <span class="asset-row__id">
            <span class="asset-row__name">${escapeHtml(h.ticker)}</span>
            <span class="asset-row__category"><span class="dot"></span>${escapeHtml(h.group)} · ${formatPct(h.actualW)}</span>
          </span>
          <span class="asset-row__mid" aria-hidden="true">
            <span><small>จำนวนหุ้น</small>${fmtShares(h.shares)}</span>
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

  return `
    <div class="detail-grid">
      ${stat("จำนวนหุ้น", fmtShares(h.shares))}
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
      <div class="detail-block__foot"><span>${formatMoney(h.investedTHB, "THB", 0)} / ${formatMoney(h.targetTHB, "THB", 0)}</span><span>เหลือ ${formatMoney(h.remainingTHB, "THB", 0)}</span></div>
    </div>` : ""}
    ${val ? valuationMini(val) : ""}
    ${trades.length ? `<p class="detail-note">มีบันทึกซื้อขาย ${trades.length} รายการ · <a href="#ledger" data-ledger="${escapeHtml(h.ticker)}">ดูรายการ</a></p>` : ""}`;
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
  els.valAssumptions.innerHTML = chips.map(([k, v]) => `<span class="chip"><span class="chip-k">${k}</span>${formatPct(v)}</span>`).join("");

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
  const color = h ? colorOf(h.group) : GROUP_COLOR["หุ้นรายตัว"];
  const head = `
    <header class="val-card__head">
      <span class="asset-avatar" style="--c:${color}">${escapeHtml(initials(v.ticker))}</span>
      <div class="val-card__id">
        <h3>${escapeHtml(v.ticker)}</h3>
        <span>P/E ${fmtMultiple(v.pe)} · เหมาะสม ${fmtMultiple(v.fairPE)}</span>
      </div>
      <span class="signal signal--${sig.kind}">${escapeHtml(sig.title)}</span>
    </header>`;

  if (!isNum(v.intrinsic) || v.intrinsic <= 0 || !isNum(v.price)) {
    return `
      <article class="val-card val-card--na">
        ${head}
        <dl class="val-stats">
          <div><dt>ราคาปัจจุบัน</dt><dd>${formatMoney(v.price, "USD")}</dd></div>
          <div><dt>EPS ที่ใช้</dt><dd class="${tone(v.eps)}">${fmtNum(v.eps, 2)}</dd></div>
        </dl>
        <p class="val-note">${escapeHtml(sig.detail || "ประเมินด้วยวิธีกำไรไม่ได้")}</p>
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
          <div><dt>EPS ที่ใช้</dt><dd>${fmtNum(v.eps, 2)}</dd></div>
          <div><dt>การเติบโต 5 ปีแรก</dt><dd>${formatPct(v.growth)}</dd></div>
        </dl>
      </details>
      ${sig.detail ? `<p class="val-note">${escapeHtml(sig.detail)}</p>` : ""}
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
    return `
      <div class="ledger-row" style="--c:${colorOf(groupOf(t.ticker))}">
        <span class="asset-avatar">${escapeHtml(initials(t.ticker))}</span>
        <span class="asset-row__id">
          <span class="asset-row__name">${escapeHtml(t.ticker)} <span class="side ${t.isSell ? "side--sell" : "side--buy"}">${escapeHtml(t.side)}</span></span>
          <span class="asset-row__category">${fmtShares(t.qty)} หุ้น @ ${formatMoney(t.price, "USD")}${t.dateText ? ` · ${escapeHtml(t.dateText)}` : ""}</span>
          ${t.note ? `<span class="ledger-note">${escapeHtml(t.note)}</span>` : ""}
        </span>
        <span class="asset-row__figures">
          <span class="asset-row__value ${t.isSell ? "is-gain" : ""}">${t.isSell ? "+" : ""}${m.main}</span>
          ${t.fee ? `<span class="asset-row__hint">ค่าธรรมเนียม ${formatMoney(t.fee, "USD")}</span>` : `<span class="asset-row__hint">${m.hint}</span>`}
        </span>
      </div>`;
  }).join("");
}

/* =========================================================
   MASTER RENDER + ROUTER
   ========================================================= */
function renderAll() {
  if (!state.data) return;
  els.goalCard.hidden = false;
  els.allocCard.hidden = false;
  els.currencySeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.cur === state.cur)));
  els.currencySeg.classList.toggle("is-disabled", fxRate() === null);
  renderHero();
  renderGoal();
  renderAllocation();
  renderNextBuy();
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

els.refreshBtn.addEventListener("click", () => load());

document.addEventListener("click", (e) => {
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
  if (document.visibilityState === "visible") load();
}, CONFIG.REFRESH_MS);

/* =========================================================
   INIT
   ========================================================= */
(function init() {
  els.sheetLink.href = SHEET_URL;
  loadPrefs();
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
