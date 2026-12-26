import { createInterface } from "node:readline/promises";
import { writeFileSync } from "node:fs";
const ui = createInterface({ input: process.stdin, output: process.stdout });
// Saved to an untracked file, never to wrangler.jsonc.
const path = new URL("../.env.deploy", import.meta.url);
try {
  const id = (await ui.question("D1 Database ID: ")).trim();
  if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    throw Error("Invalid D1 ID");
  const folders = (await ui.question("Drive folder IDs or URLs (comma separated): "))
    .split(",").map(x=>x.trim()).filter(Boolean).map(x=>x.split("/folders/").pop().split("?")[0].replace(/\/$/,""));
  if(!folders.length || folders.some(x=>!/^[\w-]{5,150}$/.test(x))) throw Error("Invalid Drive folder ID");
  const folder=[...new Set(folders)].join(",");
  const url = (
    await ui.question("Site URL (https://okima.YOUR-SUBDOMAIN.workers.dev): ")
  ).trim();
  if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+\/?$/i.test(url))
    throw Error("Invalid HTTPS origin");
  const origin = new URL(url).origin;
  writeFileSync(
    path,
    `OKIMA_D1_ID=${id}\nOKIMA_FOLDER_ID=${folder}\nOKIMA_ORIGIN=${origin}\n`,
    { mode: 0o600 },
  );
  console.log(
    "Saved .env.deploy (private, ignored by Git). Add the same three names in Cloudflare: Settings > Build > Build variables and secrets.\nGoogle redirect URI: " +
      origin +
      "/api/callback",
  );
} finally {
  ui.close();
}
