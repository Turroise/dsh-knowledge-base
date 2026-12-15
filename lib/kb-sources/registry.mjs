/**
 * 文献源注册表（唯一配置真源）。
 *
 * One small JSON document under $DSH_HOME/storages/knowledge-base/sources.json holds
 * every connector's credentials. Rules that the rest of the host relies on:
 *
 *   - the file is written atomically and with mode 0600 (directory 0700);
 *   - nothing outside this module ever returns a secret: callers receive
 *     `redactRegistry()` output, where every secret becomes `{configured:true}`;
 *   - a secret never reaches a log or an error string (`sanitizeText` strips the
 *     configured values from upstream messages before they are surfaced).
 *
 * No dependency beyond node:fs / node:path / node:os, so the module loads in the
 * offline tests exactly as it loads in the Host.
 */
import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveSourcesDir } from "../kb-env.mjs";

export const REGISTRY_VERSION = 1;
export const SOURCE_IDS = Object.freeze(["zotero", "mendeley", "endnote"]);
export const REGISTRY_FILE = "sources.json";

/** KB_SOURCES_DIR overrides the storage directory; default is $DSH_HOME/storages/knowledge-base. */
export function resolveStorageDir(env) {
  return resolveSourcesDir(env);
}

export function emptyRegistry() {
  return { version: REGISTRY_VERSION, updatedAt: null, sources: {} };
}

/** Which keys are secret for each source (the only ones redactRegistry hides). */
const SECRET_FIELDS = Object.freeze({
  zotero: Object.freeze(["apiKey"]),
  mendeley: Object.freeze(["clientSecret", "accessToken", "refreshToken"]),
  endnote: Object.freeze([])
});

/** A stored source object, or null when it was never configured. */
export function sourceOf(registry, id) {
  if (registry === null || typeof registry !== "object") return null;
  const sources = registry.sources !== null && typeof registry.sources === "object" ? registry.sources : {};
  const entry = sources[id];
  return entry !== null && typeof entry === "object" ? entry : null;
}

export function isConfigured(registry, id) {
  const entry = sourceOf(registry, id);
  if (entry === null || entry.enabled === false) return false;
  if (id === "zotero") return typeof entry.apiKey === "string" && entry.apiKey.length > 0 && typeof entry.userId === "string" && entry.userId.length > 0;
  if (id === "mendeley") return typeof entry.clientId === "string" && entry.clientId.length > 0;
  /* EndNote needs no credential: "configured" simply means an entry was saved. */
  return entry !== null && Object.keys(entry).length > 0;
}

/** Public shape: ids, status and which secret fields are present — never a value. */
export function redactSource(id, entry) {
  const cfg = entry !== null && typeof entry === "object" ? entry : {};
  const secrets = SECRET_FIELDS[id] || [];
  const redacted = {};
  for (const [key, value] of Object.entries(cfg)) {
    if (secrets.includes(key)) continue;
    if (key === "expiresAt" || key === "updatedAt" || key === "redirectUri" || key === "baseUrl" || key === "libraryType") {
      redacted[key] = typeof value === "string" ? value : null;
      continue;
    }
    if (key === "userId" || key === "libraryId" || key === "clientId") {
      redacted[key] = typeof value === "string" ? value : null;
      continue;
    }
    if (key === "enabled") {
      redacted.enabled = value !== false;
      continue;
    }
  }
  const secretState = {};
  for (const key of secrets) secretState[key] = { configured: typeof cfg[key] === "string" && cfg[key].length > 0 };
  /* Non-secret top-level switch so the client can enable/disable cloud writes.
     Only Mendeley has a write API; Zotero/EndNote are always read-only here. */
  const writeEnabled = id === "mendeley" && (cfg.writeEnabled === true || cfg.write_enabled === true);
  return {
    id,
    kind: id,
    configured: isConfigured({ sources: { [id]: cfg } }, id),
    writeEnabled,
    fields: redacted,
    secrets: secretState
  };
}

export function redactRegistry(registry) {
  const doc = registry !== null && typeof registry === "object" ? registry : emptyRegistry();
  const sources = doc.sources !== null && typeof doc.sources === "object" ? doc.sources : {};
  return {
    version: REGISTRY_VERSION,
    updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null,
    path: "$DSH_HOME/storages/knowledge-base/" + REGISTRY_FILE,
    sources: SOURCE_IDS.map((id) => redactSource(id, sources[id] === undefined ? null : sources[id]))
  };
}

/** Strip every configured secret from a string that came from upstream/argv. */
export function sanitizeText(text, registry) {
  let out = typeof text === "string" ? text : String(text === undefined ? "" : text);
  for (const id of SOURCE_IDS) {
    const entry = sourceOf(registry, id);
    if (entry === null) continue;
    for (const key of SECRET_FIELDS[id] || []) {
      const value = entry[key];
      if (typeof value !== "string" || value.length < 4) continue;
      out = out.split(value).join("[redacted]");
    }
  }
  return out;
}

/** Read + parse the registry; a missing file is an empty registry, not an error. */
export async function readRegistry(storageDir) {
  const file = join(storageDir, REGISTRY_FILE);
  let text;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if (error && error.code === "ENOENT") return emptyRegistry();
    throw error;
  }
  let doc = null;
  try {
    doc = JSON.parse(text);
  } catch {
    doc = null;
  }
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return emptyRegistry();
  if (doc.sources === null || typeof doc.sources !== "object" || Array.isArray(doc.sources)) doc.sources = {};
  return { version: REGISTRY_VERSION, updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : null, sources: doc.sources };
}

/** Atomic 0600 write; the directory is created 0700 (and repaired if it is wider). */
export async function writeRegistry(storageDir, registry) {
  await mkdir(storageDir, { recursive: true, mode: 0o700 });
  try {
    await chmod(storageDir, 0o700);
  } catch {
    /* best effort: a foreign owner may refuse chmod */
  }
  const doc = {
    version: REGISTRY_VERSION,
    updatedAt: new Date().toISOString(),
    sources: registry !== null && typeof registry === "object" && registry.sources !== null && typeof registry.sources === "object" ? registry.sources : {}
  };
  const file = join(storageDir, REGISTRY_FILE);
  const temporary = file + ".tmp-" + process.pid + "-" + Date.now();
  await writeFile(temporary, JSON.stringify(doc, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  await rename(temporary, file);
  await chmod(file, 0o600);
  return doc;
}

/** Save one source (merging with what is stored); returns the new registry. */
export async function saveSource(storageDir, id, patch) {
  if (!SOURCE_IDS.includes(id)) throw new Error("unknown source " + id);
  const registry = await readRegistry(storageDir);
  const current = sourceOf(registry, id) || {};
  const next = { ...current, ...patch, kind: id, enabled: patch.enabled !== false };
  registry.sources[id] = next;
  await writeRegistry(storageDir, registry);
  return registry;
}

/** Remove one source's credentials (the entry itself is deleted). */
export async function clearSource(storageDir, id) {
  if (!SOURCE_IDS.includes(id)) throw new Error("unknown source " + id);
  const registry = await readRegistry(storageDir);
  delete registry.sources[id];
  await writeRegistry(storageDir, registry);
  return registry;
}

export async function registryMode(storageDir) {
  const info = await stat(join(storageDir, REGISTRY_FILE));
  return info.mode & 0o777;
}
