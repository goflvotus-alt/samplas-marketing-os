// SYSTEM DIRECTOR STEP 3: read-only system diagnostics as MCP tools (scripts/system-diagnostics.mjs).
// OAuth only, scope system:read, separate from samplas.read, coupon:* and member:*. Hidden and refused in the none
// and dev-noauth modes (requiresOAuth). The server sets the work folder and loopback port; a tool argument never
// does. The engine module is loaded, and the store opened, only on the first system tool call.
import { ToolError, envelope } from "./upstream.mjs";
import { SYSTEM_SCOPES } from "./mcp-auth.mjs";

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const strict = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, required });
const INPUT_CODES = new Set(["UNKNOWN_DIAGNOSTIC", "INPUT_NOT_ACCEPTED", "INVALID_CAMPAIGN_ID"]);

async function runDiagnostic(tool, diagnostic, args, ctx) {
  // Second check besides tools/list and tools/call filtering: a direct dispatch without the grant gets nothing.
  const grants = new Set(ctx.scopes || []);
  if (!SYSTEM_SCOPES.every(scope => grants.has(scope))) throw new ToolError("FORBIDDEN", "system:read is required");
  const engine = typeof ctx.systemDiagnostics === "function" ? await ctx.systemDiagnostics() : null;
  if (!engine) throw new ToolError("UPSTREAM_UNAVAILABLE", "System diagnostics are not configured on this server");
  const out = await engine(diagnostic, args);
  if (!out.ok) {
    throw new ToolError(INPUT_CODES.has(out.error) ? "VALIDATION_FAILED" : "UPSTREAM_UNAVAILABLE", `Diagnostic refused or failed: ${out.error}`,
      { retryable: out.error === "DIAGNOSTIC_TIMEOUT", details: { diagnosticError: out.error } });
  }
  return envelope(tool, out.data, { source: out.meta.source, dataAsOf: out.meta.asOf, completeness: out.meta.completeness,
    notes: [`diagnostic result ${out.data.result}`, ...out.meta.notes] });
}

const tool = (name, title, description, diagnostic, input = strict({}), argsOf = () => ({})) => ({
  name, title, description, input, requiresOAuth: true, requiredScopes: SYSTEM_SCOPES, annotations: read,
  run: (args, _up, ctx = {}) => runDiagnostic(name, diagnostic, argsOf(args), ctx)
});

export const SYSTEM_TOOLS = [
  tool("get_system_health", "System health",
    "Render commit, Node version, uptime, persistent-disk access and free space of the Marketing OS server. No environment values. Read-only.", "health"),
  tool("check_database_integrity", "Promotion analytics database integrity",
    "PROMOTION ANALYTICS store: integrity_check, schema version and hash, row counts, logical-v1 hash, first BASELINE revision and BUYER/NON_BUYER/UNVERIFIED counts, snapshot count. No rows or IDs. Read-only.", "database"),
  tool("check_backup_integrity", "Promotion analytics backup integrity",
    "Backups in promotion-analytics/backups: integrity, schema and logical-v1 hash, and SAME / SOURCE_AHEAD / CHANGED against the store. SOURCE_AHEAD only means rows were added after the backup, not that they are correct. Read-only.", "backups"),
  tool("get_scheduler_status", "Weekly scheduler status",
    "Weekly Work Report and Weekly Performance PDF: config present, enabled, required settings, last run state, attempts, retry and next run times. No config contents, paths or file names. Never runs a scheduler.", "schedulers"),
  tool("check_promotion_api", "Promotion analytics API check",
    "Calls the four fixed GET /api/promotion-analytics routes of this server over loopback. The observation (live Cafe24 reads) runs only when observe is true, once. Returns status, time, completeness, ledgerAgreement, BASELINE state and confirmed counts only.",
    "promotionApi",
    strict({
      campaignId: { type: "string", pattern: "^[A-Za-z0-9_-]{3,64}$", description: "Registered campaign ID" },
      observe: { type: "boolean", default: false, description: "true runs the live observation once; default false" }
    }, ["campaignId"]),
    ({ campaignId, observe }) => ({ campaignId, observe: observe === true }))
];
