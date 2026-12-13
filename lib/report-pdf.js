// Phone-sized PDF report in the USofa Hub style (logo, red accent,
// big numbers, sections of rows), built from structured content.

import PDFDocument from "pdfkit";
import { readFileSync } from "node:fs";

const asset = (p) => readFileSync(new URL(`../assets/${p}`, import.meta.url));

const W = 360;
const H = 640;
const M = 22;
const INNER = W - 2 * M;
const RED = "#c8102e";
const INK = "#1f2430";
const GRAY = "#6b7280";
const LINE = "#e3e3e0";
const TILE = "#f3f3f1";
const FOOT = 34;

export function renderReportPdf(spec) {
  const fonts = { regular: asset("fonts/DejaVuSans.ttf"), bold: asset("fonts/DejaVuSans-Bold.ttf") };
  let logo = null;
  try {
    logo = asset("usofa_logo.png");
  } catch {
    logo = null;
  }

  const doc = new PDFDocument({ size: [W, H], margin: 0, bufferPages: true, autoFirstPage: false, info: { Title: spec.title || "Hub report" } });
  doc.registerFont("R", fonts.regular);
  doc.registerFont("B", fonts.bold);
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  let y = 0;

  const header = () => {
    if (logo) doc.image(logo, M, 16, { height: 22 });
    doc.font("B").fontSize(8).fillColor(INK).text(spec.header_title || "Báo cáo Hub", M, 17, { width: INNER, align: "right", lineBreak: false });
    if (spec.header_sub) doc.font("R").fontSize(6.5).fillColor(GRAY).text(spec.header_sub, M, 29, { width: INNER, align: "right", lineBreak: false });
    doc.moveTo(M, 44).lineTo(W - M, 44).lineWidth(0.6).strokeColor(LINE).stroke();
    y = 56;
  };

  const newPage = () => {
    doc.addPage({ size: [W, H], margin: 0 });
    header();
  };

  const room = (h) => {
    if (y + h > H - FOOT - 8) newPage();
  };

  const textH = (s, font, size, width = INNER) => {
    doc.font(font).fontSize(size);
    return doc.heightOfString(String(s), { width, lineGap: 1.5 });
  };

  const para = (s, font, size, color, { width = INNER, x = M, gap = 4 } = {}) => {
    if (s === undefined || s === null || s === "") return;
    const h = textH(s, font, size, width);
    room(h);
    doc.font(font).fontSize(size).fillColor(color).text(String(s), x, y, { width, lineGap: 1.5 });
    y += h + gap;
  };

  newPage();

  if (spec.kicker) para(String(spec.kicker).toUpperCase(), "B", 8.5, RED, { gap: 3 });
  para(spec.title || "Báo cáo Hub", "B", 22, INK, { gap: 3 });
  para(spec.subtitle, "R", 9.5, GRAY, { gap: 10 });

  // number tiles, two per row
  const stats = (spec.stats || []).slice(0, 8);
  const colW = (INNER - 8) / 2;
  for (let i = 0; i < stats.length; i += 2) {
    const row = stats.slice(i, i + 2);
    const hs = row.map((s) => 10 + textH(s.value, "B", 20, colW - 16) + 2 + textH(s.label || "", "R", 10, colW - 16) + 10);
    const h = Math.max(...hs);
    room(h + 6);
    row.forEach((s, j) => {
      const x = M + j * (colW + 8);
      doc.rect(x, y, colW, h).fill(TILE);
      doc.font("B").fontSize(20).fillColor(INK).text(String(s.value), x + 8, y + 10, { width: colW - 16, lineGap: 1.5 });
      const vh = textH(s.value, "B", 20, colW - 16);
      doc.font("R").fontSize(10).fillColor(GRAY).text(String(s.label || ""), x + 8, y + 12 + vh, { width: colW - 16, lineGap: 1.5 });
    });
    y += h + 6;
  }
  if (stats.length) y += 2;
  para(spec.note, "R", 10.5, GRAY, { gap: 8 });

  for (const sec of spec.sections || []) {
    y += 8;
    room(textH(sec.heading || "", "B", 15) + 60);
    para(sec.heading, "B", 15, INK, { gap: 6 });
    para(sec.text, "R", 11.5, INK, { gap: 6 });
    for (const b of sec.bullets || []) para(`• ${b}`, "R", 11.5, INK, { gap: 3 });
    const items = sec.items || [];
    items.forEach((it, idx) => {
      const valueW = it.value ? Math.min(150, doc.font("B").fontSize(12).widthOfString(String(it.value)) + 4) : 0;
      const titleW = INNER - valueW - (valueW ? 8 : 0);
      const lines = (it.lines || []).filter((l) => l !== undefined && l !== null && l !== "");
      const titleFont = it.bold === false ? "R" : "B";
      const th = textH(it.title || "", titleFont, 12, titleW);
      const lh = lines.reduce((s, l) => s + textH(l, "R", 11) + 1, 0);
      room(th + lh + 12);
      doc.font(titleFont).fontSize(12).fillColor(INK).text(String(it.title || ""), M, y, { width: titleW, lineGap: 1.5 });
      if (it.value) doc.font("B").fontSize(12).fillColor(INK).text(String(it.value), W - M - valueW, y, { width: valueW, align: "right", lineGap: 1.5 });
      y += th + 1;
      for (const l of lines) {
        const h = textH(l, "R", 11);
        doc.font("R").fontSize(11).fillColor(it.muted_lines ? GRAY : INK).text(String(l), M, y, { width: INNER, lineGap: 1.5 });
        y += h + 1;
      }
      y += 4;
      if (idx < items.length - 1) {
        doc.moveTo(M, y).lineTo(W - M, y).lineWidth(0.5).strokeColor(LINE).stroke();
        y += 5;
      }
    });
  }

  // footers
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const fy = H - FOOT + 10;
    doc.moveTo(M, fy - 6).lineTo(W - M, fy - 6).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.font("B").fontSize(6.5).fillColor(RED).text("USofa Hub", M, fy, { continued: true, lineBreak: false });
    doc.font("R").fillColor(GRAY).text(` · ${spec.footer || "Sale & Marketing"}`, { lineBreak: false });
    doc.font("R").fontSize(6.5).fillColor(GRAY).text(`Trang ${i + 1}`, M, fy, { width: INNER, align: "right", lineBreak: false });
  }
  doc.end();
  return done;
}
