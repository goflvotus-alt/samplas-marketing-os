import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";

test("server wiring: MCP is off by default and only dynamically imported when MCP_ENABLED=on", async () => {
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.match(server, /const mcpEnabled = env\.MCP_ENABLED === "on";/);
  assert.doesNotMatch(server, /^import .*scripts\/mcp\//m, "no static import of the MCP module");
  assert.match(server, /import\("\.\/scripts\/mcp\/mcp-route\.mjs"\)/);
  assert.match(server, /if \(mcpEnabled && \(url\.pathname === "\/mcp" \|\| url\.pathname\.startsWith\("\/\.well-known\/oauth-protected-resource"\)\)\) \{/);
  const render = await readFile(new URL("../render.yaml", import.meta.url), "utf8");
  for (const key of ["MCP_ENABLED", "MCP_RESOURCE_URL", "OAUTH_ISSUER", "MCP_ALLOWED_SUBJECTS"]) {
    assert.match(render, new RegExp(`- key: ${key}\\n\\s+sync: false`), key);
  }
});

test("MCP module safety: no writes, no shell, no non-GET upstream calls", async () => {
  const dir = new URL("../scripts/mcp/", import.meta.url);
  for (const file of await readdir(dir)) {
    const source = await readFile(new URL(file, dir), "utf8");
    assert.doesNotMatch(source, /method:\s*"(POST|PUT|PATCH|DELETE)"/, file);
    assert.doesNotMatch(source, /node:child_process|writeFile|appendFile|rename\(|unlink\(|rm\(/, file);
    assert.doesNotMatch(source, /samplas\.(propose|apply)/, file);
  }
});

test("MCP runtime does not load the MCP SDK or a schema library (memory gate)", async () => {
  const dir = new URL("../scripts/mcp/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f !== "smoke.mjs")) {
    const source = await readFile(new URL(file, dir), "utf8");
    assert.doesNotMatch(source, /from "(@modelcontextprotocol\/|zod|ajv|hono)/, file);
  }
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  // STEP 07-G: @simplewebauthn/server is allowed only as a lazy import for the coupon approval page (never at start-up).
  // Weekly performance PDF: pdfkit is allowed only as a lazy import inside the Sunday renderer (never at start-up).
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ["@simplewebauthn/server", "exceljs", "jose", "pdfkit"]);
  assert.match(pkg.dependencies["@simplewebauthn/server"], /^\d+\.\d+\.\d+$/, "pinned exactly");
  assert.match(pkg.dependencies.pdfkit, /^\d+\.\d+\.\d+$/, "pinned exactly");
  for (const file of (await readdir(new URL("../scripts/", import.meta.url), { recursive: true })).filter((f) => f.endsWith(".mjs"))) {
    const source = await readFile(new URL(`../scripts/${file}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /from "@simplewebauthn\//, `${file}: static import of the WebAuthn library`);
    assert.doesNotMatch(source, /from "pdfkit"/, `${file}: static import of the PDF library`);
  }
  const server = await readFile(new URL("../server.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(server, /from "@simplewebauthn\//);
  assert.doesNotMatch(server, /from "pdfkit"/);
});
