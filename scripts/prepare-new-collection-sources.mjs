import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ExcelJS from "exceljs";
import { buildCafe24EcountProductMatchingDiagnostic } from "./diagnose-cafe24-ecount-product-matching.mjs";

export async function readDiscountWorkbook(path) {
  const bytes = Buffer.isBuffer(path) ? path : await readFile(path);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const rows = [];
  if (!workbook.worksheets.length) throw new Error("Garage discount workbook is empty");
  for (const sheet of workbook.worksheets) {
    if (sheet.getCell("A2").text.trim() !== "품목코드" ||
        sheet.getCell("H2").text.trim() !== "할인율 %") {
      throw new Error("Unknown garage workbook layout: " + sheet.name);
    }
    sheet.eachRow((row, index) => {
      const code = row.getCell(1).text.trim();
      if (index <= 2 || !code) return;
      const cell = row.getCell(8).value;
      const rate = cell && typeof cell === "object" ? cell.result : cell;
      if (cell !== null && rate !== "품절" &&
          !(typeof rate === "number" && Number.isFinite(rate) && rate >= 0 && rate <= 100)) {
        throw new Error("Unknown discount value: " + sheet.name + "!H" + index);
      }
      rows.push({ code, applied: typeof rate === "number" && rate > 0 });
    });
  }
  if (!rows.length) throw new Error("Garage discount workbook has no items");
  return { at: new Date().toISOString(), completeness: "COMPLETE", rows,
    sha256: createHash("sha256").update(bytes).digest("hex") };
}

const normalizeName = value => String(value ?? "").normalize("NFKC").toUpperCase()
  .replace(/\[[^\]]*\]/g, "").replace(/[^A-Z0-9가-힣]+/g, " ").trim();
const snapshot = (at, complete, rows) => ({ at, completeness: complete ? "COMPLETE" : "PARTIAL", rows });

// GINZI (B0000BFV): DIRECTOR instruction, never added automatically; only an operator list entry can include it.
const autoReviewHeld = new Set(["B0000BFV"]);
// A brand formally approved in Brand Master (confirmed + active) whose sourcing master says WHOLESALE counts as reviewed.
// Missing or unknown sourcing (route fallback null), HYBRID, CONSIGNMENT or a suggested/inactive entry stays unreviewed.
export const autoReviewedBrand = row => row?.active === true && row.nameSource === "confirmed" &&
  row.sourcing_type === "WHOLESALE" && !autoReviewHeld.has(row.brand_code);

export async function prepareSources({ ecount, cafe24, garage, brand, policy, approvedCarnet, discount, brandList, brandAliases, reviewedBrands }) {
  const completeCafe24 = cafe24.stoppedReason === "end_of_catalog" &&
    cafe24.products?.length > 0 && new Set(cafe24.products.map(p => p.product_no)).size === cafe24.products.length;
  const completeEcount = ecount.complete === true && ecount.items?.length > 0 && ecount.items.length === ecount.total &&
    new Set(ecount.items.map(p => p.prodCd)).size === ecount.items.length;
  const completeGarage = garage.pages?.at(-1) === 0 && garage.rows?.length > 0 && garage.total === garage.rows.length &&
    garage.pages.reduce((sum, count) => sum + count, 0) === garage.rows.length &&
    new Set(garage.rows.map(row => row.productNo)).size === garage.rows.length;
  const sourceTimes = [Date.parse(brand.at), Date.parse(policy.at)];
  const completePolicy = sourceTimes.every(Number.isFinite) && brand.ok === true && policy.ok === true &&
    brand.brands?.length === brand.brandCount && policy.policies?.length === policy.count &&
    new Set(policy.policies.map(row => row.brand_code)).size === policy.count;
  const matching = completeCafe24 && completeEcount ? await buildCafe24EcountProductMatchingDiagnostic({
    cafe24ProductsOverride: cafe24.products,
    ecountProductsOverride: ecount.items.map(row => ({
      productCode: row.prodCd, productName: row.rawProductName,
      specification: row.specification, barcode: row.barcode
    })),
    brandSourcesOverride: { brandMaster: brand, brandList: brandList ?? [], aliases: brandAliases ?? [] }
  }) : null;
  const links = (matching?.results ?? []).filter(row => row.ecount && row.cafe24).map(row => ({
    code: row.ecount.productCode, productNo: row.cafe24.productNo,
    exact: row.classification.startsWith("exact_"), consignment: row.ecount.consignmentCandidate,
    barcode: row.ecount.barcode
  }));
  const policyByBrand = new Map((policy.policies ?? []).map(row => [row.brand_code, row]));
  const approved = approvedCarnet.map(String);
  if (approved.some(id => !/^[1-9]\d*$/.test(id)) || new Set(approved).size !== approved.length) {
    throw new Error("Invalid CARNET approval list");
  }
  // Brands without a commercial-policy row count only when an operator listed them or autoReviewedBrand holds.
  if (!Array.isArray(reviewedBrands) || reviewedBrands.some(code => typeof code !== "string" || !code)) {
    throw new Error("Invalid reviewed brand list");
  }
  return {
    ecount: snapshot(ecount.generatedAt, completeEcount && !!matching, links),
    cafe24: snapshot(cafe24.at, completeCafe24, (cafe24.products ?? []).map(row => ({
      productNo: String(row.product_no), brandCode: row.brand_code, name: row.product_name, createdDate: row.created_date,
      registrationConflict: Boolean(row.updated_date && Date.parse(row.updated_date) < Date.parse(row.created_date)),
      identityKey: normalizeName(row.product_name) ? row.brand_code + "|" + normalizeName(row.product_name) : "",
      display: row.display === "T", selling: row.selling === "T",
      soldOut: row.sold_out === "F" ? false : row.sold_out === "T" ? true : null
    }))),
    garage: snapshot(garage.at, completeGarage, garage.rows ?? []),
    discount,
    policy: snapshot(completePolicy ? new Date(Math.min(...sourceTimes)).toISOString() : null, completePolicy, (brand.brands ?? []).map(row => {
      const commercial = policyByBrand.get(row.brand_code)?.sourcing_type ?? null;
      const master = row.sourcing_type ?? null;
      const carnet = row.brand_code === "B00000KU";
      return { brandCode: row.brand_code, commercial, master,
        conflict: !carnet && commercial !== null && commercial !== master,
        reviewed: commercial !== null || reviewedBrands.includes(row.brand_code) || autoReviewedBrand(row),
        approvedProductNumbers: carnet ? approved : [] };
    }))
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [rawDir, workbook, carnetFile, outputDir] = process.argv.slice(2);
  if (!rawDir || !workbook || !carnetFile || !outputDir) {
    throw new Error("Usage: node scripts/prepare-new-collection-sources.mjs RAW_DIR DISCOUNT_XLSX APPROVED_CARNET_JSON OUTPUT_DIR");
  }
  const keys = ["ecount", "cafe24", "garage", "brand", "policy"];
  const readJson = async file => JSON.parse(await readFile(file, "utf8"));
  const [entries, approvedCarnet, discount, brandList, brandAliases, reviewedBrands] = await Promise.all([
    Promise.all(keys.map(async key => [key, await readJson(join(rawDir, key + ".json"))])),
    readJson(carnetFile), readDiscountWorkbook(workbook),
    readJson(join(rawDir, "brand-master-list.json")), readJson(join(rawDir, "brand-aliases.json")),
    readJson(join(rawDir, "reviewed-brands.json"))
  ]);
  const sources = await prepareSources({ ...Object.fromEntries(entries), approvedCarnet, discount, brandList, brandAliases, reviewedBrands });
  await mkdir(outputDir, { recursive: false, mode: 0o700 });
  for (const [key, source] of Object.entries(sources)) {
    await writeFile(join(outputDir, key + ".json"), JSON.stringify(source), { mode: 0o600, flag: "wx" });
    console.log(key, source.at, source.completeness, source.rows.length);
  }
}
