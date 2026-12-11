/**
 * Investment Ledger — API สำหรับเพิ่ม / แก้ไข / ลบ ข้อมูลในชีตจากหน้าเว็บ
 *
 * ติดตั้ง (ทำครั้งเดียว):
 *   1. เปิดไฟล์ Google Sheet "บันทึกพอร์ตลงทุน (Dime)" → Extensions → Apps Script
 *   2. ลบโค้ดเดิมใน Code.gs แล้ววางไฟล์นี้ทั้งไฟล์
 *   3. แก้รหัสในฟังก์ชัน setEditKey() → เลือก setEditKey ที่แถบบน → กด ▶ Run → Allow
 *   4. Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone) → Deploy
 *   5. คัดลอก Web app URL ไปวางในหน้าเว็บ (ปุ่มดินสอ → ตั้งค่าการแก้ไข)
 *
 * แก้โค้ดไฟล์นี้ภายหลัง ต้อง Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy
 * (ถ้ากด New deployment จะได้ URL ใหม่ทุกครั้ง)
 *
 * การอ่านข้อมูลบนเว็บไม่ได้ผ่านไฟล์นี้ (เว็บอ่านชีตตรง) ไฟล์นี้ใช้เฉพาะตอนเขียนข้อมูล
 * และทุกคำขอต้องมีรหัสแก้ไขที่ตรงกับ EDIT_KEY
 */

const TAB_PORTFOLIO = "พอร์ต";
const TAB_LEDGER = "บันทึก";
const TAB_VALUATION = "ประเมินมูลค่า";

/** ตั้ง/เปลี่ยนรหัสแก้ไข: แก้ข้อความด้านล่าง แล้วเลือกฟังก์ชันนี้ กด ▶ Run (ไม่ต้อง deploy ใหม่) */
function setEditKey() {
  const myKey = "เปลี่ยนรหัสตรงนี้";
  // เช็กแค่คำขึ้นต้น จะได้ไม่พังถ้าใช้ Find & Replace เปลี่ยนข้อความตัวอย่างทั้งไฟล์
  if (!myKey || myKey.indexOf("เปลี่ยนรหัส") === 0 || myKey.length < 8) {
    throw new Error("กรุณาตั้งรหัสใหม่อย่างน้อย 8 ตัวอักษร ในบรรทัด const myKey");
  }
  PropertiesService.getScriptProperties().setProperty("EDIT_KEY", myKey);
  CacheService.getScriptCache().remove("failCount");
  Logger.log("ตั้งรหัสแก้ไขเรียบร้อย");
}

/* =========================================================
   ENTRY POINTS
   ========================================================= */
function doGet() {
  return json_({ ok: true, service: "investment-ledger", version: 2 });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return json_({ ok: false, error: "รูปแบบคำขอไม่ถูกต้อง" });
  }

  // กันการเดารหัส: ผิดเกิน 20 ครั้งใน 10 นาที ระงับการแก้ไขชั่วคราว
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get("failCount") || 0);
  if (fails >= 20) return json_({ ok: false, code: "locked", error: "ใส่รหัสผิดหลายครั้ง ระงับการแก้ไข 10 นาที" });

  const key = PropertiesService.getScriptProperties().getProperty("EDIT_KEY");
  if (!key) return json_({ ok: false, code: "nokey", error: "ยังไม่ได้ตั้งรหัสแก้ไข ให้รันฟังก์ชัน setEditKey ใน Apps Script ก่อน" });
  if (String(req.key || "") !== key) {
    cache.put("failCount", String(fails + 1), 600);
    return json_({ ok: false, code: "unauthorized", error: "รหัสแก้ไขไม่ถูกต้อง" });
  }

  const handler = ACTIONS[req.action];
  if (!handler) return json_({ ok: false, error: "ไม่รู้จักคำสั่ง: " + req.action });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: "กำลังบันทึกคำขออื่นอยู่ ลองใหม่อีกครั้ง" });
  try {
    const result = handler(req.data || {});
    SpreadsheetApp.flush();
    return json_({ ok: true, result: result || null });
  } catch (err) {
    return json_({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    lock.releaseLock();
  }
}

const ACTIONS = {
  "ping": function () { return { pong: true }; },
  "holding.add": addHolding_,
  "holding.update": updateHolding_,
  "holding.delete": deleteHolding_,
  "trade.add": addTrade_,
  "trade.update": updateTrade_,
  "trade.delete": deleteTrade_,
  "valuation.add": addValuation_,
  "valuation.update": updateValuation_,
  "valuation.delete": deleteValuation_,
  "assumptions.update": updateAssumptions_,
  "settings.update": updateSettings_,
};

/* =========================================================
   HELPERS
   ========================================================= */
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
function sheet_(name) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) throw new Error('ไม่พบแท็บ "' + name + '"');
  return sh;
}
function norm_(s) {
  return String(s === null || s === undefined ? "" : s).replace(/\s+/g, " ").trim().toLowerCase();
}
const TICKER_RE = /^[A-Z0-9][A-Z0-9.\-]{0,11}$/;
function cleanTicker_(t) {
  const s = String(t || "").trim().toUpperCase();
  if (!TICKER_RE.test(s)) throw new Error("Ticker ไม่ถูกต้อง: " + (t || "(ว่าง)"));
  return s;
}
function num_(v, label, opt) {
  opt = opt || {};
  if ((v === "" || v === null || v === undefined) && opt.allowBlank) return "";
  const n = Number(v);
  if (!isFinite(n)) throw new Error(label + " ต้องเป็นตัวเลข");
  if (opt.min !== undefined && n < opt.min) throw new Error(label + " ต้องไม่น้อยกว่า " + opt.min);
  if (opt.gt !== undefined && n <= opt.gt) throw new Error(label + " ต้องมากกว่า " + opt.gt);
  if (opt.max !== undefined && n > opt.max) throw new Error(label + " ต้องไม่เกิน " + opt.max);
  return n;
}
function text_(v, max) {
  return String(v === null || v === undefined ? "" : v).trim().slice(0, max || 200);
}
function date_(v) {
  if (!v) return "";
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error("วันที่ต้องอยู่ในรูปแบบ YYYY-MM-DD");
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
// หาคอลัมน์จากชื่อหัวตาราง (ตรงทั้งคำก่อน แล้วค่อยขึ้นต้นด้วย) คืนเลขคอลัมน์ 1-based หรือ -1
function findCol_(headers, names) {
  const hs = headers.map(norm_);
  for (let i = 0; i < names.length; i++) {
    const idx = hs.indexOf(norm_(names[i]));
    if (idx >= 0) return idx + 1;
  }
  for (let i = 0; i < names.length; i++) {
    const n = norm_(names[i]);
    const idx = hs.findIndex(function (h) { return h && h.indexOf(n) === 0; });
    if (idx >= 0) return idx + 1;
  }
  return -1;
}
function need_(col, label) {
  if (col < 0) throw new Error('ไม่พบคอลัมน์ "' + label + '" ในชีต');
  return col;
}

/* =========================================================
   แท็บ พอร์ต
   ========================================================= */
function portfolioLayout_() {
  const sh = sheet_(TAB_PORTFOLIO);
  const values = sh.getDataRange().getValues();
  let headerRow = -1;
  for (let i = 0; i < values.length; i++) {
    if (norm_(values[i][0]) === "ticker") { headerRow = i + 1; break; }
  }
  if (headerRow < 0) throw new Error('ไม่พบหัวตาราง "Ticker" ในแท็บพอร์ต');

  const rows = [];
  let totalRow = -1;
  for (let r = headerRow; r < values.length; r++) {
    const a = String(values[r][0]).trim();
    if (a === "รวม") { totalRow = r + 1; break; }
    if (a) rows.push({ row: r + 1, ticker: a.toUpperCase() });
  }
  if (totalRow < 0) throw new Error('ไม่พบแถว "รวม" ในแท็บพอร์ต');

  const headers = values[headerRow - 1];
  return {
    sh: sh,
    headerRow: headerRow,
    totalRow: totalRow,
    rows: rows,
    width: sh.getLastColumn(),
    col: {
      ticker: 1,
      group: findCol_(headers, ["กลุ่ม"]),
      target: findCol_(headers, ["สัดส่วนเป้าหมาย"]),
      symbol: findCol_(headers, ["รหัสดึงราคา"]),
      logo: findCol_(headers, ["โลโก้"]),
      dr: findCol_(headers, ["DR ในไทย", "DR"]),
      divFreq: findCol_(headers, ["ความถี่ปันผล"]),
      dps: findCol_(headers, ["ปันผลต่อหุ้นต่อปี (USD)", "ปันผลต่อหุ้นต่อปี"]),
    },
    labels: values.slice(0, headerRow - 1),
  };
}

function findHolding_(L, ticker) {
  const t = String(ticker || "").trim().toUpperCase();
  const hit = L.rows.filter(function (x) { return x.ticker === t; })[0];
  if (!hit) throw new Error("ไม่พบ " + t + " ในแท็บพอร์ต");
  return hit;
}

// ตรวจข้อมูลทั้งหมดก่อนแตะชีต จะได้ไม่มีแถวที่บันทึกไปครึ่งเดียว
function holdingFields_(L, ticker, d) {
  const group = text_(d.group, 40);
  if (!group) throw new Error("กรุณาระบุกลุ่ม");
  need_(L.col.group, "กลุ่ม");
  need_(L.col.target, "สัดส่วนเป้าหมาย");
  return {
    ticker: ticker,
    group: group,
    targetW: num_(d.targetW, "สัดส่วนเป้าหมาย", { min: 0, max: 1 }),
    symbol: text_(d.symbol, 30).toUpperCase() || ticker,
    logo: text_(d.logo, 300),
    dr: d.dr === undefined ? undefined : drList_(d.dr),
    divFreq: d.divFreq === undefined ? undefined : divFreq_(d.divFreq),
    dps: d.dps === undefined ? undefined : (num_(d.dps, "ปันผลต่อหุ้นต่อปี", { min: 0, max: 10000, allowBlank: true }) || 0),
  };
}
const DIV_FREQS_ = ["รายเดือน", "รายไตรมาส", "รายครึ่งปี", "รายปี", "ไม่จ่าย"];
function divFreq_(v) {
  const f = text_(v, 20) || "ไม่จ่าย";
  if (DIV_FREQS_.indexOf(f) < 0) throw new Error("ความถี่ปันผลต้องเป็น " + DIV_FREQS_.join(" / "));
  return f;
}
// รายชื่อ DR ในไทย คั่นด้วยจุลภาค เช่น "NVDA80, NVDA01"
function drList_(v) {
  const list = text_(v, 200).toUpperCase().split(/[\s,]+/).filter(String);
  list.forEach(function (s) {
    if (!/^[A-Z0-9]{2,15}$/.test(s)) throw new Error("ชื่อ DR ไม่ถูกต้อง: " + s);
  });
  return list.join(", ");
}
function writeHoldingFields_(L, row, f) {
  const sh = L.sh;
  sh.getRange(row, L.col.ticker).setValue(f.ticker);
  sh.getRange(row, L.col.group).setValue(f.group);
  sh.getRange(row, L.col.target).setValue(f.targetW);
  if (L.col.symbol > 0) sh.getRange(row, L.col.symbol).setValue(f.symbol);
  if (L.col.logo > 0) sh.getRange(row, L.col.logo).setValue(f.logo);
  if (L.col.dr > 0 && f.dr !== undefined) sh.getRange(row, L.col.dr).setValue(f.dr);
  if (L.col.divFreq > 0 && f.divFreq !== undefined) sh.getRange(row, L.col.divFreq).setValue(f.divFreq);
  if (L.col.dps > 0 && f.dps !== undefined) sh.getRange(row, L.col.dps).setValue(f.dps);
}

// หลังเพิ่ม/ลบแถว: ปรับช่วงเซลล์ในแถว "รวม" และตารางสรุปตามกลุ่มให้ครอบหุ้นทุกแถวพอดี
function fixPortfolioRanges_() {
  const L = portfolioLayout_();
  if (!L.rows.length) return;
  const first = L.rows[0].row;
  const last = L.rows[L.rows.length - 1].row;
  const lastRow = L.sh.getLastRow();
  const range = L.sh.getRange(L.totalRow, 1, lastRow - L.totalRow + 1, L.width);
  const formulas = range.getFormulas();
  const re = /(\$?[A-Z]{1,3})(\$?)(\d+):(\$?[A-Z]{1,3})(\$?)(\d+)/g;
  formulas.forEach(function (row, ri) {
    row.forEach(function (f, ci) {
      if (!f) return;
      const next = f.replace(re, function (m, c1, d1, r1, c2, d2, r2) {
        r1 = Number(r1); r2 = Number(r2);
        if (r1 > L.headerRow && r2 < L.totalRow && r1 <= r2) return c1 + d1 + first + ":" + c2 + d2 + last;
        return m;
      });
      if (next !== f) L.sh.getRange(L.totalRow + ri, ci + 1).setFormula(next);
    });
  });
}

function addHolding_(d) {
  const ticker = cleanTicker_(d.ticker);
  const L = portfolioLayout_();
  if (L.rows.some(function (x) { return x.ticker === ticker; })) throw new Error(ticker + " มีอยู่ในพอร์ตแล้ว");
  if (!L.rows.length) throw new Error("ต้องมีหุ้นอย่างน้อย 1 ตัวในตารางเพื่อใช้เป็นแม่แบบสูตร");
  const f = holdingFields_(L, ticker, d);
  // ไม่ให้ติดค่าที่กรอกเองของแถวแม่แบบมาด้วย
  if (f.dr === undefined) f.dr = "";
  if (f.divFreq === undefined) f.divFreq = "ไม่จ่าย";
  if (f.dps === undefined) f.dps = 0;
  if (d.addValuation) valuationFields_(d); // ตรวจค่าประเมินมูลค่าก่อนเพิ่มแถว

  // แทรกแถวใหม่ "ข้างใน" ตาราง (ก่อนแถวหุ้นตัวสุดท้าย) ให้ช่วง SUM/SUMIF/กราฟ ขยายครอบแถวใหม่เอง
  const tpl = L.rows[L.rows.length - 1].row;
  L.sh.insertRowBefore(tpl);
  L.sh.getRange(tpl + 1, 1, 1, L.width).copyTo(L.sh.getRange(tpl, 1, 1, L.width));
  writeHoldingFields_(L, tpl, f);
  fixPortfolioRanges_();

  if (d.addValuation) addValuation_({ ticker: ticker, growth: d.growth, fairPE: d.fairPE });
  return { ticker: ticker };
}

function updateHolding_(d) {
  const original = String(d.original || "").trim().toUpperCase();
  const ticker = cleanTicker_(d.ticker || original);
  const L = portfolioLayout_();
  const hit = findHolding_(L, original);
  if (ticker !== original && L.rows.some(function (x) { return x.ticker === ticker; })) {
    throw new Error(ticker + " มีอยู่ในพอร์ตแล้ว");
  }
  writeHoldingFields_(L, hit.row, holdingFields_(L, ticker, d));

  // เปลี่ยนชื่อ Ticker → เปลี่ยนในแท็บบันทึกและประเมินมูลค่าด้วย เพื่อให้สูตร SUMIF ยังจับคู่ได้
  if (ticker !== original) {
    renameTicker_(TAB_LEDGER, ledgerLayout_().col.ticker, 2, original, ticker);
    const V = valuationLayout_();
    if (V) renameTicker_(TAB_VALUATION, 1, V.headerRow + 1, original, ticker);
  }
  return { ticker: ticker };
}

function renameTicker_(tab, col, startRow, from, to) {
  const sh = sheet_(tab);
  const n = sh.getLastRow() - startRow + 1;
  if (n <= 0 || col <= 0) return;
  const range = sh.getRange(startRow, col, n, 1);
  const vals = range.getValues();
  let changed = false;
  vals.forEach(function (r) {
    if (String(r[0]).trim().toUpperCase() === from) { r[0] = to; changed = true; }
  });
  if (changed) range.setValues(vals);
}

function deleteHolding_(d) {
  const L = portfolioLayout_();
  const hit = findHolding_(L, d.ticker);
  if (L.rows.length <= 1) throw new Error("ลบหุ้นตัวสุดท้ายในตารางไม่ได้ (ต้องเหลือไว้เป็นแม่แบบสูตร)");
  L.sh.deleteRow(hit.row);
  fixPortfolioRanges_();

  let trades = 0;
  if (d.deleteTrades) {
    const T = ledgerLayout_();
    const n = T.sh.getLastRow() - 1;
    if (n > 0) {
      const vals = T.sh.getRange(2, T.col.ticker, n, 1).getValues();
      for (let i = vals.length - 1; i >= 0; i--) {
        if (String(vals[i][0]).trim().toUpperCase() === hit.ticker) { T.sh.deleteRow(i + 2); trades++; }
      }
    }
  }
  let valuation = false;
  if (d.deleteValuation) {
    const V = valuationLayout_();
    const v = V && V.rows.filter(function (x) { return x.ticker === hit.ticker; })[0];
    if (v && V.rows.length > 1) { V.sh.deleteRow(v.row); valuation = true; }
  }
  return { ticker: hit.ticker, tradesDeleted: trades, valuationDeleted: valuation };
}

function updateSettings_(d) {
  const L = portfolioLayout_();
  const target = d.targetTHB !== undefined ? num_(d.targetTHB, "ทุนเป้าหมาย", { gt: 0 }) : undefined;
  const rate = d.rate !== undefined ? num_(d.rate, "อัตราแลกเปลี่ยน", { gt: 0, max: 1000 }) : undefined;
  const spread = d.spread !== undefined ? num_(d.spread, "ส่วนต่างเรท", { min: -10, max: 10 }) : undefined;
  const fallback = d.fallbackRate !== undefined ? num_(d.fallbackRate, "เรทสำรอง", { gt: 0, max: 1000 }) : undefined;
  const writes = [];
  L.labels.forEach(function (row, i) {
    for (let c = 0; c + 1 < row.length; c++) {
      const label = norm_(row[c]);
      if (target !== undefined && label.indexOf(norm_("ทุนเป้าหมาย (บาท)")) === 0) writes.push([i + 1, c + 2, target]);
      if (rate !== undefined && label.indexOf(norm_("อัตราแลกเปลี่ยน")) === 0) writes.push([i + 1, c + 2, rate, "rate"]);
      if (spread !== undefined && label.indexOf(norm_("ส่วนต่างเรท")) === 0) writes.push([i + 1, c + 2, spread]);
      if (fallback !== undefined && label.indexOf(norm_("เรทสำรอง")) === 0) writes.push([i + 1, c + 2, fallback]);
    }
  });
  if (!writes.length) throw new Error("ไม่พบช่องที่จะบันทึกในแท็บพอร์ต");
  writes.forEach(function (w) {
    const cell = L.sh.getRange(w[0], w[1]);
    // เรทเป็นสูตรเรียลไทม์ (GOOGLEFINANCE) ไม่เขียนทับ ให้ปรับที่ "ส่วนต่างเรท" แทน
    if (w[3] === "rate" && cell.getFormula()) return;
    cell.setValue(w[2]);
  });
  return { updated: writes.length };
}

/* =========================================================
   แท็บ บันทึก
   ========================================================= */
function ledgerLayout_() {
  const sh = sheet_(TAB_LEDGER);
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  return {
    sh: sh,
    col: {
      date: findCol_(headers, ["วันที่"]),
      side: findCol_(headers, ["ประเภท"]),
      ticker: need_(findCol_(headers, ["Ticker"]), "Ticker"),
      qty: need_(findCol_(headers, ["จำนวนหุ้น"]), "จำนวนหุ้น"),
      price: need_(findCol_(headers, ["ราคาต่อหุ้น"]), "ราคาต่อหุ้น"),
      fee: findCol_(headers, ["ค่าธรรมเนียม"]),
      note: findCol_(headers, ["หมายเหตุ"]),
    },
  };
}

function tradeFields_(d) {
  const ticker = cleanTicker_(d.ticker);
  const L = portfolioLayout_();
  if (!L.rows.some(function (x) { return x.ticker === ticker; })) {
    throw new Error(ticker + " ยังไม่มีในแท็บพอร์ต ให้เพิ่มหุ้นก่อน");
  }
  return {
    date: date_(d.date),
    side: d.side === "ขาย" ? "ขาย" : "ซื้อ",
    ticker: ticker,
    qty: num_(d.qty, "จำนวนหุ้น", { gt: 0 }),
    price: num_(d.price, "ราคาต่อหุ้น", { gt: 0 }),
    fee: num_(d.fee || 0, "ค่าธรรมเนียม", { min: 0 }),
    note: text_(d.note, 300),
  };
}
function writeTrade_(T, row, f) {
  const c = T.col;
  if (c.date > 0) T.sh.getRange(row, c.date).setValue(f.date);
  if (c.side > 0) T.sh.getRange(row, c.side).setValue(f.side);
  T.sh.getRange(row, c.ticker).setValue(f.ticker);
  T.sh.getRange(row, c.qty).setValue(f.qty);
  T.sh.getRange(row, c.price).setValue(f.price);
  if (c.fee > 0) T.sh.getRange(row, c.fee).setValue(f.fee);
  if (c.note > 0) T.sh.getRange(row, c.note).setValue(f.note);
}

// ป้องกันแก้/ลบผิดแถว: แถวที่ส่งมาต้องยังเป็น Ticker เดิม
function checkTradeRow_(T, d) {
  const row = Number(d.row);
  if (!(row >= 2) || row > T.sh.getLastRow()) throw new Error("ไม่พบแถวที่ต้องการ กรุณารีเฟรชหน้าเว็บ");
  const current = String(T.sh.getRange(row, T.col.ticker).getValue()).trim().toUpperCase();
  const expected = String((d.expect && d.expect.ticker) || "").trim().toUpperCase();
  if (!current || current !== expected) throw new Error("รายการในชีตถูกเปลี่ยนไปแล้ว กรุณารีเฟรชหน้าเว็บแล้วลองใหม่");
  return row;
}

function addTrade_(d) {
  const T = ledgerLayout_();
  const f = tradeFields_(d);
  const n = Math.max(T.sh.getLastRow() - 1, 1);
  const vals = T.sh.getRange(2, T.col.ticker, n, 1).getValues();
  let last = 1;
  vals.forEach(function (v, i) { if (String(v[0]).trim()) last = i + 2; });
  const row = last + 1;
  if (row > T.sh.getMaxRows()) T.sh.insertRowsAfter(T.sh.getMaxRows(), 50);
  writeTrade_(T, row, f);
  return { row: row };
}

function updateTrade_(d) {
  const T = ledgerLayout_();
  const row = checkTradeRow_(T, d);
  writeTrade_(T, row, tradeFields_(d));
  return { row: row };
}

function deleteTrade_(d) {
  const T = ledgerLayout_();
  const row = checkTradeRow_(T, d);
  T.sh.deleteRow(row);
  return { row: row };
}

/* =========================================================
   แท็บ ประเมินมูลค่า
   ========================================================= */
function valuationLayout_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(TAB_VALUATION);
  if (!sh) return null;
  const values = sh.getDataRange().getValues();
  let headerRow = -1;
  for (let i = 0; i < values.length; i++) {
    if (norm_(values[i][0]) === "ticker") { headerRow = i + 1; break; }
  }
  if (headerRow < 0) throw new Error('ไม่พบหัวตาราง "Ticker" ในแท็บประเมินมูลค่า');
  const rows = [];
  for (let r = headerRow; r < values.length; r++) {
    const a = String(values[r][0]).trim().toUpperCase();
    if (!TICKER_RE.test(a)) break; // จบตารางที่แถวว่างหรือข้อความอธิบาย
    rows.push({ row: r + 1, ticker: a });
  }
  const headers = values[headerRow - 1];
  return {
    sh: sh,
    headerRow: headerRow,
    rows: rows,
    width: sh.getLastColumn(),
    labels: values.slice(0, headerRow - 1),
    col: {
      epsManual: findCol_(headers, ["EPS กรอกเอง"]),
      growth: findCol_(headers, ["การเติบโตกำไร", "การเติบโต"]),
      fairPE: findCol_(headers, ["P/E ที่เหมาะสม"]),
      roic: findCol_(headers, ["ROIC (12 เดือน)", "ROIC"]),
    },
  };
}

function valuationFields_(d) {
  const f = {};
  if (d.growth !== undefined && d.growth !== "") f.growth = num_(d.growth, "อัตราเติบโต", { min: -0.5, max: 1 });
  if (d.fairPE !== undefined && d.fairPE !== "") f.fairPE = num_(d.fairPE, "P/E ที่เหมาะสม", { gt: 0, max: 500 });
  if (d.epsManual !== undefined) f.epsManual = num_(d.epsManual, "EPS กรอกเอง", { allowBlank: true });
  if (d.roic !== undefined) f.roic = num_(d.roic, "ROIC", { min: -10, max: 10, allowBlank: true });
  return f;
}
function writeValuationFields_(V, row, f) {
  if (f.growth !== undefined) V.sh.getRange(row, need_(V.col.growth, "การเติบโตกำไร")).setValue(f.growth);
  if (f.fairPE !== undefined) V.sh.getRange(row, need_(V.col.fairPE, "P/E ที่เหมาะสม")).setValue(f.fairPE);
  if (f.epsManual !== undefined && V.col.epsManual > 0) V.sh.getRange(row, V.col.epsManual).setValue(f.epsManual);
  if (f.roic !== undefined && V.col.roic > 0) V.sh.getRange(row, V.col.roic).setValue(f.roic);
}

function addValuation_(d) {
  const ticker = cleanTicker_(d.ticker);
  const V = valuationLayout_();
  if (!V) throw new Error('ไม่พบแท็บ "' + TAB_VALUATION + '"');
  if (V.rows.some(function (x) { return x.ticker === ticker; })) return { ticker: ticker, existed: true };
  if (!V.rows.length) throw new Error("ต้องมีหุ้นอย่างน้อย 1 ตัวในตารางประเมินมูลค่าเพื่อใช้เป็นแม่แบบสูตร");
  const f = valuationFields_({
    growth: d.growth !== undefined && d.growth !== "" ? d.growth : 0.1,
    fairPE: d.fairPE !== undefined && d.fairPE !== "" ? d.fairPE : 20,
  });
  const tpl = V.rows[V.rows.length - 1].row;
  V.sh.insertRowBefore(tpl); // แทรกข้างในตาราง ให้ conditional formatting ขยายตาม
  V.sh.getRange(tpl + 1, 1, 1, V.width).copyTo(V.sh.getRange(tpl, 1, 1, V.width));
  V.sh.getRange(tpl, 1).setValue(ticker);
  if (V.col.epsManual > 0) V.sh.getRange(tpl, V.col.epsManual).setValue("");
  if (V.col.roic > 0) V.sh.getRange(tpl, V.col.roic).setValue(""); // ROIC ต้องกรอกเองทีละตัว
  writeValuationFields_(V, tpl, f);
  return { ticker: ticker };
}

function updateValuation_(d) {
  const V = valuationLayout_();
  if (!V) throw new Error('ไม่พบแท็บ "' + TAB_VALUATION + '"');
  const t = String(d.ticker || "").trim().toUpperCase();
  const hit = V.rows.filter(function (x) { return x.ticker === t; })[0];
  if (!hit) throw new Error("ไม่พบ " + t + " ในแท็บประเมินมูลค่า");
  writeValuationFields_(V, hit.row, valuationFields_(d));
  return { ticker: t };
}

function deleteValuation_(d) {
  const V = valuationLayout_();
  if (!V) throw new Error('ไม่พบแท็บ "' + TAB_VALUATION + '"');
  const t = String(d.ticker || "").trim().toUpperCase();
  const hit = V.rows.filter(function (x) { return x.ticker === t; })[0];
  if (!hit) throw new Error("ไม่พบ " + t + " ในแท็บประเมินมูลค่า");
  if (V.rows.length <= 1) throw new Error("ลบตัวสุดท้ายในตารางไม่ได้ (ต้องเหลือไว้เป็นแม่แบบสูตร)");
  V.sh.deleteRow(hit.row);
  return { ticker: t };
}

function updateAssumptions_(d) {
  const V = valuationLayout_();
  if (!V) throw new Error('ไม่พบแท็บ "' + TAB_VALUATION + '"');
  const map = [
    ["discount", "อัตราผลตอบแทนที่ต้องการ", { gt: 0, max: 1 }],
    ["terminal", "การเติบโตระยะยาว", { min: -0.05, max: 0.2 }],
    ["mos", "margin of safety", { min: 0, max: 0.9 }],
    ["aaa", "ผลตอบแทนหุ้นกู้", { gt: 0, max: 1 }],
  ];
  if (d.discount !== undefined && d.terminal !== undefined && Number(d.discount) <= Number(d.terminal)) {
    throw new Error("Discount rate ต้องมากกว่าอัตราเติบโตระยะยาว");
  }
  // ตรวจทุกค่าก่อน แล้วค่อยเขียน จะได้ไม่บันทึกครึ่ง ๆ กลาง ๆ
  const writes = [];
  V.labels.forEach(function (row, i) {
    const label = norm_(row[0]);
    map.forEach(function (m) {
      if (label.indexOf(norm_(m[1])) === 0 && d[m[0]] !== undefined && d[m[0]] !== "") {
        writes.push([i + 1, num_(d[m[0]], m[1], m[2])]);
      }
    });
  });
  writes.forEach(function (w) { V.sh.getRange(w[0], 2).setValue(w[1]); });
  return { updated: writes.length };
}
