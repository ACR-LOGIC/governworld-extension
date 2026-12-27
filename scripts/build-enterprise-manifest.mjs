import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcManifestPath = resolve(root, "manifest.json");
const outManifestPath = resolve(root, process.argv[2] ?? "dist-enterprise/manifest.json");

const manifest = JSON.parse(readFileSync(srcManifestPath, "utf8"));
const permissions = new Set(manifest.permissions ?? []);
permissions.add("nativeMessaging");
manifest.permissions = [...permissions];

const optionalPermissions = (manifest.optional_permissions ?? []).filter(
  (p) => p !== "nativeMessaging"
);
manifest.optional_permissions = optionalPermissions;

mkdirSync(dirname(outManifestPath), { recursive: true });
writeFileSync(outManifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`Enterprise manifest written to ${outManifestPath} (nativeMessaging promoted to required permissions)`);
