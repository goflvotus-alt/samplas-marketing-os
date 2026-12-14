import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const isNewArrivalsSchedule = (folderName) => /^NEW-ARRIVALS-/i.test(folderName);
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));

export async function requireNewArrivalsRegistration(plan, { configPath = process.env.SAMPLAS_IG_REGISTRATION_CONFIG, read = readJson } = {}) {
  if (!/^NEW-ARRIVALS-\d{8}$/.test(plan.folderName) || !plan.registration?.mappingProposal ||
      !configPath || !isDeepStrictEqual(await read(configPath), plan.registration)) {
    throw new Error("new_arrivals_registration_mismatch");
  }
}

export async function verifyNewArrivalsSchedule(plan, { configPath, read = readJson, check } = {}) {
  await requireNewArrivalsRegistration(plan, { configPath, read });
  const manifest = await read(join(plan.folderDir, "manifest.json"));
  if (!isDeepStrictEqual(manifest, plan.manifest)) throw new Error("new_arrivals_manifest_changed");
  if (!check) {
    const helper = join(homedir(), "Library", "Application Support", "SAMPLAS", "Runtime", "asset-picker", "new-arrivals-preflight.mjs");
    ({ callPreflight: check } = await import(pathToFileURL(helper).href));
  }
  const { mappingProposal: proposal, slotIso, captionSha256 } = plan.registration;
  const result = await check({ proposal, manifest, schedule: { slotIso, captionSha256 }, attest: true });
  if (result?.ok !== true || result.attested !== true || result.required !== proposal.mappings.length ||
      result.ready !== result.required || !result.required) throw new Error("new_arrivals_preflight_failed");
}


// Both publishers must claim the same durable episode before either can click or publish.
export async function claimChromeEpisode(plan, { credential, fetchImpl = fetch } = {}) {
  if (!credential) {
    const helper = join(homedir(),"Library","Application Support","SAMPLAS","Runtime","asset-picker","new-arrivals-preflight.mjs");
    credential = await (await import(pathToFileURL(helper).href)).mosCredential();
  }
  if (!credential?.base || !credential.auth) throw Error("new_arrivals_publication_claim_unavailable");
  const base = new URL(credential.base);
  if (base.protocol !== "https:" || base.username || base.password) throw Error("new_arrivals_publication_claim_unavailable");
  const response = await fetchImpl(new URL("/api/new-arrivals/publications",base),{
    method:"POST", redirect:"error", signal:AbortSignal.timeout(15000),
    headers:{authorization:"Basic "+Buffer.from(credential.auth).toString("base64"),"content-type":"application/json"},
    body:JSON.stringify({mode:"claim-chrome",folderName:plan.folderName,slotIso:plan.slot.iso,captionSha256:plan.registration.captionSha256})
  });
  const result=await response.json().catch(()=>null);
  if(!response.ok||result?.ok!==true||result.owner!=="chrome")throw Error("new_arrivals_publication_claim_refused");
}
