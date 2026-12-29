// WEEKLY REPORT PACKAGE STEP 02-A: week folder and 01-05 file names. The listing below copies the shape of the real
// official folder on 2026-12-28 (names, nesting, variants); the owner name is replaced by OWNER.
import { test } from "node:test";
import assert from "node:assert/strict";
import { packageWeek, packagePlan, resolvePackage } from "../scripts/weekly-report-package.mjs";

const CONFIG = { rootDir: "/2_OWNER 주간 보고서", workPrefix: "OWNER_주간업무보고서", performancePrefix: "OWNER_주간성과보고서" };
const R = CONFIG.rootDir;
const plan = (day) => packagePlan(packageWeek(day), CONFIG);
const names = (p) => p.files.map(f => f.name);

test("week: Monday-Sunday KST from any day of the week, Sunday included", () => {
  for (const d of ["2026-12-21", "2026-12-24", "2026-12-27"]) assert.deepEqual(packageWeek(d), { since: "2026-12-21", until: "2026-12-27" }, d);
  assert.deepEqual(packageWeek("2026-12-28"), { since: "2026-12-28", until: "2027-01-03" });
  assert.throws(() => packageWeek("2026-12-32"), /invalid date/);
});

test("folder and 01-05 names of a normal week", () => {
  const p = plan("2026-12-27");
  assert.equal(p.folder, `${R}/2026/12월/OWNER_주간업무보고서_1221-1227`);
  assert.deepEqual(names(p), ["01. OWNER_주간업무보고서_1221-1227.xlsx", "02. OWNER_주간성과보고서_1221-1227.pdf",
    "03. INSTAGRAM_1221-1227.xlsx", "04. META ADS_1221-1227.xlsx", "05. NAVER ADS_1221-1227.xlsx"]);
  assert.ok(p.files.every(f => f.path === `${p.folder}/${f.name}`));
});

test("year and month come from the week's last day (Sunday)", () => {
  const y = plan("2026-12-31"); // 2026-12-28 .. 2027-01-03
  assert.equal(y.folder, `${R}/2027/1월/OWNER_주간업무보고서_1228-0103`);
  assert.equal(y.files[0].name, "01. OWNER_주간업무보고서_1228-0103.xlsx");
  const m = plan("2026-11-30"); // 2026-11-30 .. 2026-12-06
  assert.equal(m.folder, `${R}/2026/12월/OWNER_주간업무보고서_1130-1206`);
  assert.equal(plan("2027-02-28").folder, `${R}/2027/2월/OWNER_주간업무보고서_0222-0228`); // ends on the month's last day
  assert.equal(plan("2027-03-01").folder, `${R}/2027/3월/OWNER_주간업무보고서_0301-0307`);
  assert.equal(plan("2028-02-29").folder, `${R}/2028/3월/OWNER_주간업무보고서_0228-0305`); // leap day, ends in March
});

test("only a whole Monday-Sunday week; incomplete or unsafe config refused", () => {
  assert.throws(() => packagePlan({ since: "2026-12-22", until: "2026-12-28" }, CONFIG), /Monday-Sunday/); // Tue-Mon platform week
  assert.throws(() => packagePlan({ since: "2026-12-21", until: "2026-12-26" }, CONFIG), /Monday-Sunday/);
  assert.throws(() => packagePlan(packageWeek("2026-12-21"), { ...CONFIG, workPrefix: "" }), /config_incomplete workPrefix/);
  assert.throws(() => packagePlan(packageWeek("2026-12-21"), { ...CONFIG, performancePrefix: "a/b" }), /invalid prefix/);
  assert.throws(() => packagePlan(packageWeek("2026-12-21"), { ...CONFIG, rootDir: "relative" }), /invalid rootDir/);
});

// Real 2026 folder shape (2026-12-28): legacy files in the month folder, one renamed week folder, and variants.
const F = (path) => ({ path, type: "folder" }), D = (path) => ({ path, type: "file" });
const M = `${R}/2026/12월`;
const LISTING = [
  F(`${R}/2026`), F(M),
  D(`${M}/OWNER_주간업무보고서_1130-1206.xlsx`),
  F(`${M}/OWNER_주간업무보고서_1207-1213`),
  D(`${M}/OWNER_주간업무보고서_1207-1213/01. OWNER_주간업무보고서_1207-1213.xlsx`),
  D(`${M}/OWNER_주간업무보고서_1207-1213/02. OWNER_주간성과보고서_1207-1213.pdf`),
  D(`${M}/OWNER_주간업무보고서_1207-1213/03. INSTAGRAM_1207-1213.xlsx`),
  D(`${M}/OWNER_주간업무보고서_1207-1213/04. META ADS_1207-1213.xlsx`),
  D(`${M}/OWNER_주간업무보고서_1207-1213/05. NAVER ADS_1207-1213.xlsx`),
  F(`${M}/OWNER_주간업무보고서_1214-1220`),
  D(`${M}/OWNER_주간업무보고서_1214-1220/01_OWNER_주간업무보고서_1214-1220.xlsx`),
  D(`${M}/OWNER_주간업무보고서_1214-1220/02_OWNER_주간마케팅_1214-1220 검토 보고서 픽스 X.pdf`),
  D(`${M}/OWNER_주간업무보고서_1214-1220/03. INSTAGRAM_1214-1220.xlsx`),
  F(`${M}/OWNER_주간업무보고서_1221-1227`),
  D(`${M}/OWNER_주간업무보고서_1221-1227/01. OWNER_주간업무보고서_1221-1227.xlsx`),
  D(`${M}/OWNER_주간업무보고서_1221-1227/03. INSTAGRAM_1215-1221.xlsx`) // Tue-Mon platform file, other period
];
const resolve = (day, list = LISTING) => resolvePackage(plan(day), list, CONFIG);
const states = (r) => Object.fromEntries(r.slots.map(s => [s.slot, s.state]));

test("no overwrite: a filled slot is EXISTS in any naming variant; only empty slots are NEW", () => {
  const full = resolve("2026-12-13");
  assert.deepEqual(states(full), { "01": "EXISTS", "02": "EXISTS", "03": "EXISTS", "04": "EXISTS", "05": "EXISTS" }, "complete week: nothing to write");
  const variants = resolve("2026-12-20");
  assert.deepEqual(states(variants), { "01": "EXISTS", "02": "EXISTS", "03": "EXISTS", "04": "NEW", "05": "NEW" }, "01_ / 02_ variants count");
  const other = resolve("2026-12-27");
  assert.deepEqual(states(other), { "01": "EXISTS", "02": "NEW", "03": "EXISTS", "04": "NEW", "05": "NEW" }, "a 03 of another period still fills 03");
  assert.deepEqual(other.slots.find(s => s.slot === "03").existing, [`${M}/OWNER_주간업무보고서_1221-1227/03. INSTAGRAM_1215-1221.xlsx`]);
});

test("pre-package layout: a loose {workPrefix}_{tag}.xlsx fills slot 01; the new folder is planned", () => {
  const r = resolve("2026-12-06");
  assert.deepEqual([r.folderExists, r.folder, states(r)["01"], states(r)["02"]], [false, `${M}/OWNER_주간업무보고서_1130-1206`, "EXISTS", "NEW"]);
});

test("same week twice: a renamed or moved folder is reused; two folders block the week", () => {
  const moved = [...LISTING, F(`${R}/2027/1월/old name_1228-0103`)];
  const r = resolve("2026-12-31", moved);
  assert.deepEqual([r.folderExists, r.folder, r.blocked], [true, `${R}/2027/1월/old name_1228-0103`, null]);
  assert.ok(r.slots.every(s => s.state === "NEW" && s.path.startsWith(`${R}/2027/1월/old name_1228-0103/`)));
  const twice = resolve("2026-12-27", [...LISTING, F(`${R}/2026/12월/copy_1221-1227`)]);
  assert.deepEqual([twice.blocked, twice.slots.length], ["DUPLICATE_WEEK_FOLDER", 0]);
  assert.equal(resolve("2027-01-10", LISTING).folderExists, false, "1221-1227 never matches 0104-0110");
});

test("new week, empty year: folder and all five slots NEW; Unicode NFD listing matches", () => {
  const r = resolve("2027-01-06", []);
  assert.deepEqual([r.folder, r.folderExists, r.blocked], [`${R}/2027/1월/OWNER_주간업무보고서_0104-0110`, false, null]);
  assert.ok(r.slots.every(s => s.state === "NEW"));
  const nfd = LISTING.map(e => ({ ...e, path: e.path.normalize("NFD") }));
  assert.deepEqual(states(resolve("2026-12-20", nfd)), states(resolve("2026-12-20")));
});
