#!/usr/bin/env node
// STEP 02-B: import a restored member list (RESTORED_EVIDENCE) for one registered promotion.
//
//   node scripts/promotion-registry-import-evidence.mjs --store <promotion-registry.sqlite> --promotion <id> --file <evidence.json> [--apply --actor <name>]
//
// Without --apply it only checks: the store is opened read-only and nothing is written. --apply appends one
// membership_evidence row (append-only; the same file imported again changes nothing). The store must already exist
// and is never created here. --store has no default, so a production store is only touched when named explicitly.
//
// evidence.json: { "sourceName": "...", "note": "...", "members": [{ "productNo": "16123", "categoryNo": 474,
//   "confidence": "CONFIRMED" | "UNCERTAIN", "evidence": "SELECTION_SHEET_EXACT_NAME" }, ...] }
// sourceSha256 is the sha256 of the evidence file itself.
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { getPromotion, importMembershipEvidence, openRegistryStore, openRegistryStoreReadOnly, validateMembershipEvidence } from "./promotion-registry.mjs";

export function runImport(argv, { now = Date.now, out = (line) => console.log(line) } = {}) {
  const { values } = parseArgs({ args: argv, options: { store: { type: "string" }, promotion: { type: "string" }, file: { type: "string" },
    apply: { type: "boolean", default: false }, actor: { type: "string" } } });
  if (!values.store || !values.promotion || !values.file) throw Object.assign(new Error("--store, --promotion and --file are required"), { code: "USAGE" });
  if (values.apply && !values.actor) throw Object.assign(new Error("--apply needs --actor"), { code: "USAGE" });
  const bytes = readFileSync(values.file);
  const body = JSON.parse(bytes.toString("utf8"));
  const input = { sourceName: body.sourceName, note: body.note ?? null, members: body.members, sourceSha256: createHash("sha256").update(bytes).digest("hex") };
  const checked = validateMembershipEvidence(input);
  const db = values.apply ? openRegistryStore(values.store) : openRegistryStoreReadOnly(values.store);
  try {
    if (!getPromotion(db, values.promotion)) throw Object.assign(new Error(`promotion ${values.promotion} is not registered`), { code: "NOT_FOUND" });
    const counts = { members: checked.members.length, confirmed: checked.members.filter((m) => m.confidence === "CONFIRMED").length,
      uncertain: checked.members.filter((m) => m.confidence === "UNCERTAIN").length };
    if (!values.apply) { out(JSON.stringify({ mode: "check", promotionId: values.promotion, sourceSha256: input.sourceSha256, ...counts })); return { mode: "check", ...counts }; }
    const result = importMembershipEvidence(db, values.promotion, input, { actor: values.actor, now });
    out(JSON.stringify({ mode: "apply", promotionId: values.promotion, sourceSha256: input.sourceSha256, ...result }));
    return { mode: "apply", ...result };
  } finally { db.close(); }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try { runImport(process.argv.slice(2)); }
  catch (error) { console.error(`${error.code || "ERROR"} ${error.message}`); process.exit(error.code === "USAGE" ? 2 : 1); }
}
