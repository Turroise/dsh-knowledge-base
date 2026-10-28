/**
 * Shared environment helpers for the knowledge-base plugin.
 *
 * Every personal path is resolved here from environment variables or the
 * user's home directory, never hard-coded. Both the legacy SG_* names and
 * the KB_* names are accepted so existing deployments keep working:
 *
 *   KB_ROOT / SG_KB_ROOT         knowledge-base root (default ~/knowledge-base)
 *   KB_STATE_DIR                 state dir (default $DSH_HOME/storages/knowledge-base)
 *   KB_SOURCES_DIR               sources dir (default $DSH_HOME/storages/knowledge-base)
 *   KB_PYTHON / SG_PYTHON        Python executable (default python3)
 *   SG_AGENTERO_VAULT            optional Agentero vault root
 *   KB_SCANSCI_BIN               optional scansci-pdf executable (default PATH lookup)
 *   SG_LOCAL_ROOTS               optional ':'-separated read roots for /local-file
 *   DSH_HOME                     optional DSH home (default ~/.dsh)
 */
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";

export function dshHome(env = process.env) {
  const source = env !== null && typeof env === "object" ? env : {};
  const custom = typeof source.DSH_HOME === "string" ? source.DSH_HOME.trim() : "";
  if (custom.length > 0 && isAbsolute(custom)) return custom;
  return join(homedir(), ".dsh");
}

export function defaultStateDir(env = process.env) {
  return join(dshHome(env), "storages", "knowledge-base");
}

/** State directory for settings/config.json etc. (KB_STATE_DIR overrides). */
export function resolveStateDir(env = process.env) {
  const source = env !== null && typeof env === "object" ? env : {};
  if (typeof source.KB_STATE_DIR === "string" && source.KB_STATE_DIR.trim().startsWith("/")) return source.KB_STATE_DIR.trim();
  return defaultStateDir(source);
}

/** Storage directory for sources.json / previews / sync audit (KB_SOURCES_DIR overrides). */
export function resolveSourcesDir(env = process.env) {
  const source = env !== null && typeof env === "object" ? env : {};
  if (typeof source.KB_SOURCES_DIR === "string" && source.KB_SOURCES_DIR.trim().startsWith("/")) return source.KB_SOURCES_DIR.trim();
  return defaultStateDir(source);
}

/** Knowledge-base root (KB_ROOT first, then SG_KB_ROOT, then ~/knowledge-base). */
export function resolveKbRoot(env = process.env) {
  const source = env !== null && typeof env === "object" ? env : {};
  for (const key of ["KB_ROOT", "SG_KB_ROOT"]) {
    const value = typeof source[key] === "string" ? source[key].trim() : "";
    if (value.length > 0 && isAbsolute(value)) return value;
  }
  return join(homedir(), "knowledge-base");
}

/** Python interpreter candidates, ordered: KB_PYTHON, SG_PYTHON, python3. */
export function pythonCandidates(env = process.env) {
  const source = env !== null && typeof env === "object" ? env : {};
  const out = [];
  for (const key of ["KB_PYTHON", "SG_PYTHON"]) {
    const value = typeof source[key] === "string" ? source[key].trim() : "";
    if (value.length > 0 && out.includes(value) === false) out.push(value);
  }
  if (out.includes("python3") === false && out.includes("python") === false) out.push("python3");
  return out;
}
