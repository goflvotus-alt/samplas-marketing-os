#!/usr/bin/env node
// COUPON DIRECTOR STEP 07-G: administrator commands for coupon approver passkeys. Run on the server itself
// (Render Shell for the live service), so only someone signed in to the hosting account can enroll an approver.
//   node scripts/coupon-passkey-admin.mjs invite <approver> --by <admin>   one-time enrollment code (15 minutes)
//   node scripts/coupon-passkey-admin.mjs list                             passkeys and invites (no secrets)
//   node scripts/coupon-passkey-admin.mjs revoke <approver> --by <admin>   all passkeys and open invites of one approver
//   node scripts/coupon-passkey-admin.mjs revoke-key <prefix> --by <admin> one passkey (ID prefix from list)
// The database is the coupon write store: COUPON_WRITE_DB, else WORK_DIR/coupon-director/coupon-write.sqlite.
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openStore } from "./coupon-write-flow.mjs";
import { createInvite, listApprovers, revoke } from "./coupon-passkey.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dbPath = resolve(process.env.COUPON_WRITE_DB || join(resolve(process.env.WORK_DIR || join(root, "work")), "coupon-director", "coupon-write.sqlite"));
const [command, target, ...rest] = process.argv.slice(2);
const byAt = rest.indexOf("--by");
const by = byAt >= 0 ? rest[byAt + 1] ?? "" : "";

const db = openStore(dbPath);
try {
  if (command === "invite") {
    if (!by) throw new Error("--by <your name> is required");
    const invite = createInvite(db, { approver: target, createdBy: by });
    console.log(`Enrollment code for ${invite.approver} (valid until ${invite.expiresAt}, one use):\n\n  ${invite.code}\n`);
    console.log("Give it to the approver in person or by phone. They open <service URL>/api/coupon-approvals/passkeys/enroll");
    console.log("in their own browser (never an automation profile), enter the code and confirm with Touch ID.");
  } else if (command === "list") {
    console.log(JSON.stringify(listApprovers(db), null, 2));
  } else if (command === "revoke" || command === "revoke-key") {
    if (!by) throw new Error("--by <your name> is required");
    console.log(JSON.stringify(revoke(db, command === "revoke" ? { approver: target, by } : { credentialPrefix: target, by })));
  } else {
    console.log("usage: invite <approver> --by <admin> | list | revoke <approver> --by <admin> | revoke-key <prefix> --by <admin>");
    process.exitCode = 2;
  }
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
