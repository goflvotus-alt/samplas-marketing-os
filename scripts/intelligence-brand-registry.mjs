import { normalizeBrandCode, normalizeBrandName, normalizeBrandKey } from "./brand-engine.mjs";

export function buildIntelligenceBrandRegistry(sourceBrands = []) {
  const sources = [];
  const seenIds = new Set();
  for (const source of sourceBrands) {
    const id = normalizeBrandCode(source.brand_code);
    const name = normalizeBrandName(source.brand_name);
    if (!id || !name || seenIds.has(id)) continue;
    seenIds.add(id);
    sources.push({
      id,
      name,
      active: source.active !== false,
      aliases: parseBrandAliases(source.name_aliases),
      instagramTag: normalizeBrandName(source.instagram_tag)
    });
  }

  const canonicalGroups = Map.groupBy(sources, (source) => normalizeBrandKey(source.name));
  const canonicalOwners = new Map();
  for (const [key, candidates] of canonicalGroups) {
    canonicalOwners.set(key, selectBrandOwner(key, candidates));
  }

  const claims = new Map();
  const addClaim = (value, source, kind) => {
    const key = normalizeBrandKey(value);
    const owner = canonicalOwners.get(normalizeBrandKey(source.name));
    if (!key || !owner) return;
    const candidates = claims.get(key) || [];
    candidates.push({ ...owner, value, kind });
    claims.set(key, candidates);
  };
  for (const source of sources) {
    addClaim(source.name, source, "canonical");
    for (const alias of source.aliases) addClaim(alias, source, "name_alias");
    if (source.instagramTag) addClaim(source.instagramTag, source, "instagram_tag");
  }

  const keyOwners = new Map();
  for (const [key, candidates] of claims) keyOwners.set(key, selectBrandOwner(key, candidates));
  const brands = [...canonicalOwners.entries()]
    .filter(([key, owner]) => keyOwners.get(key)?.id === owner.id)
    .map(([, owner]) => ({ id: owner.id, name: owner.name, active: owner.active }));
  const aliases = [];
  for (const source of sources) {
    const canonicalOwner = keyOwners.get(normalizeBrandKey(source.name));
    aliases.push({ alias: source.id, brandId: canonicalOwner.id, source: canonicalOwner.id === source.id ? "cafe24_brand_code" : "duplicate_cafe24_brand_code" });
    for (const [value, kind] of [...source.aliases.map((alias) => [alias, "name_alias"]), [source.instagramTag, "instagram_tag"]]) {
      const owner = keyOwners.get(normalizeBrandKey(value));
      if (value && owner && normalizeBrandKey(value) !== normalizeBrandKey(owner.name)) aliases.push({ alias: value, brandId: owner.id, source: kind });
    }
  }
  return {
    brands: brands.sort((left, right) => left.name.localeCompare(right.name, "ko")),
    aliases: dedupeAliases(aliases)
  };
}

function selectBrandOwner(key, candidates) {
  const unique = [...new Map(candidates.map((candidate) => [candidate.id, candidate])).values()];
  const active = unique.filter((candidate) => candidate.active !== false);
  if (active.length > 1) throw new Error(`Active brand key conflict: ${key}`);
  if (active.length === 1) return active[0];
  return unique.sort((left, right) => left.id.localeCompare(right.id))[0];
}

function parseBrandAliases(value) {
  if (Array.isArray(value)) return value.map(normalizeBrandName).filter(Boolean);
  return String(value ?? "")
    .split(/[\n,]/)
    .map(normalizeBrandName)
    .filter(Boolean);
}

function dedupeAliases(aliases) {
  const seen = new Set();
  const result = [];
  for (const alias of aliases) {
    const key = normalizeBrandKey(alias.alias);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(alias);
  }
  return result.sort((left, right) => left.alias.localeCompare(right.alias, "ko"));
}
