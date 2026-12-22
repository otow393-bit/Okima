import { createInterface } from "node:readline/promises";
import { readFileSync, writeFileSync } from "node:fs";
const ui = createInterface({ input: process.stdin, output: process.stdout });
const path = new URL("../wrangler.jsonc", import.meta.url);
const cfg = JSON.parse(readFileSync(path, "utf8"));
try {
  const id = (await ui.question("D1 Database ID: ")).trim();
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    throw Error("Invalid D1 ID");
  const folder = (await ui.question("Drive folder ID or URL: "))
    .trim()
    .split("/folders/")
    .pop()
    .split("?")[0]
    .replace(/\/$/, "");
  if (!/^[\w-]{5,150}$/.test(folder)) throw Error("Invalid Drive folder ID");
  const url = (
    await ui.question("Site URL (https://okima.YOUR-SUBDOMAIN.workers.dev): ")
  ).trim();
  if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(url))
    throw Error("Invalid HTTPS origin");
  cfg.vars.ORIGIN = new URL(url).origin;
  cfg.vars.FOLDER_ID = folder;
  cfg.d1_databases[0].database_id = id;
  writeFileSync(path, JSON.stringify(cfg, null, 2) + "\n");
  console.log(
    "Saved wrangler.jsonc. Google redirect URI: " +
      cfg.vars.ORIGIN +
      "/api/callback",
  );
} finally {
  ui.close();
}
