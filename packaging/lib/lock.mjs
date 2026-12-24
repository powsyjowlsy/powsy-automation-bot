// What a part of the app needs when it runs, worked out from package-lock.json.
// `npm ls --omit=dev` can't be used: with workspaces it lists build tools too.

const INSIDE = "/node_modules/";

/** The lock's entry that Node would load for `name` from the package at `from`. */
function find(packages, from, name) {
  for (let base = from; ; ) {
    const key = `${base ? `${base}/` : ""}node_modules/${name}`;
    if (packages[key]) return key;
    if (!base) return null;
    const up = base.lastIndexOf(INSIDE);
    base = up < 0 ? "" : base.slice(0, up);
  }
}

/**
 * Every package reached from `workspace` through `dependencies`, sorted by its place in the
 * lock. `own` marks a part of Powsy itself, which the lock keeps outside node_modules.
 */
export function runtimePackages(packages, workspace) {
  const found = new Map();
  const next = [workspace];
  while (next.length > 0) {
    const from = next.pop();
    for (const name of Object.keys(packages[from].dependencies ?? {})) {
      let key = find(packages, from, name);
      if (key === null) throw new Error(`package-lock.json has no entry for ${name}, which ${from} needs. Run npm install.`);
      const own = packages[key].link === true;
      if (own) key = packages[key].resolved;
      if (found.has(key)) continue;
      const entry = packages[key];
      found.set(key, { key, name, version: entry.version, license: entry.license, own, hasInstallScript: entry.hasInstallScript === true });
      next.push(key);
    }
  }
  return [...found.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
}
