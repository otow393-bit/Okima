// Builds the private deployment config. Real identifiers never live in the
// repository: they come from Cloudflare build variables or, on your own
// machine, from the untracked .env.deploy file.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const file = (path) => new URL("../" + path, import.meta.url);
const output = file("wrangler.deploy.jsonc");
// Wrangler follows this pointer instead of the placeholder wrangler.jsonc.
const pointer = file(".wrangler/deploy/config.json");
const fail = (message) => {
  console.error("deploy-config: " + message);
  process.exit(1);
};
// Never leave an outdated config behind.
rmSync(output, { force: true });
rmSync(pointer, { force: true });

if (existsSync(file(".env.deploy"))) process.loadEnvFile(file(".env.deploy"));
const read = (name) => (process.env[name] || "").trim();
const origin = read("OKIMA_ORIGIN"),
  folder = read("OKIMA_FOLDER_ID"),
  database = read("OKIMA_D1_ID");
const required =
  process.argv.includes("--require") || process.env.WORKERS_CI === "1";
if (!origin && !folder && !database && !required) {
  console.log("deploy-config: no private settings; keeping placeholders (test build only).");
  process.exit(0);
}

// Report names only, so that values never reach a build log.
const folders = [...new Set(folder.split(",").map((x) => x.trim()).filter(Boolean))];
const invalid = [
  !(/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(origin) && !/your-subdomain/i.test(origin)) &&
    "OKIMA_ORIGIN",
  (!folders.length || !folders.every((x) => /^[\w-]{5,150}$/.test(x) && x !== "YOUR_DRIVE_FOLDER_ID")) &&
    "OKIMA_FOLDER_ID",
  !(/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(database) && /[1-9a-f]/i.test(database)) &&
    "OKIMA_D1_ID",
].filter(Boolean);
if (invalid.length)
  fail(
    "missing or invalid: " + invalid.join(", ") +
      ". Cloudflare: Settings > Build > Build variables and secrets. Local: node tools/configure.mjs",
  );

const config = JSON.parse(readFileSync(file("wrangler.jsonc"), "utf8"));
const binding = config.d1_databases?.find((x) => x.binding === "DB");
if (!binding) fail("wrangler.jsonc has no D1 binding named DB");
config.vars.ORIGIN = new URL(origin).origin;
config.vars.FOLDER_ID = folders.join(",");
binding.database_id = database;
writeFileSync(output, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
mkdirSync(new URL(".", pointer), { recursive: true });
writeFileSync(pointer, JSON.stringify({ configPath: "../../wrangler.deploy.jsonc" }) + "\n");
console.log("deploy-config: private deployment config prepared.");
