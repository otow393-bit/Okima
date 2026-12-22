import { DatabaseSync } from "node:sqlite";
import { readFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import worker from "../worker.mjs";
import { database } from "../sync.mjs";
export function local() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync("schema.sql", "utf8"));
  const env = {
    ORIGIN: "http://127.0.0.1",
    ADMIN_SUB: "100",
    ADMIN_USERNAME: "testowner",
    ADMIN_PASSWORD: crypto.randomUUID(),
    FOLDER_ID: "root01",
    DRIVE_REFRESH: "test-only",
    DB: {
      prepare(sql) {
        const s = sqlite.prepare(sql);
        return {
          bind(...args) {
            const vals = args.map((v) =>
              v instanceof ArrayBuffer ? new Uint8Array(v) : v,
            );
            return {
              run: () => ({ meta: s.run(...vals) }),
              first: () => s.get(...vals),
              all: () => ({ results: s.all(...vals) }),
            };
          },
        };
      },
      batch(ops) {
        sqlite.exec("BEGIN");
        try {
          const r = ops.map((o) => o.run());
          sqlite.exec("COMMIT");
          return r;
        } catch (e) {
          sqlite.exec("ROLLBACK");
          throw e;
        }
      },
    },
  };
  for (const id of ["100", "101", "102"]) {
    sqlite
      .prepare("INSERT INTO members(id,email) VALUES(?,?)")
      .run(id, id + "@example.org");
    sqlite
      .prepare("INSERT INTO sessions VALUES(?,?,?)")
      .run(
        createHash("sha256").update(id).digest("hex"),
        id,
        Date.now() + 3600000,
      );
  }
  return {
    env,
    sqlite,
    db: database(env),
    async req(route, body, uid = "100", headers = {}) {
      let ownerCookie = "";
      if (uid === "100" && route.startsWith("admin/")) {
        const response = await this.req(
          "owner/login",
          { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD },
          "",
        );
        ownerCookie = "; " + response.headers.get("set-cookie").split(";")[0];
      }
      return worker.fetch(
        new Request(env.ORIGIN + "/api/" + route, {
          headers: {
            Origin: env.ORIGIN,
            Cookie: "__Host-okima=" + uid + ownerCookie,
            "Content-Type": "application/json",
            ...headers,
          },
          method: body === undefined ? "GET" : "POST",
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
      );
    },
  };
}
export function seed(sqlite) {
  const cat = JSON.parse(readFileSync("catalog.json"));
  Object.entries(cat).forEach(([name, v], i) => {
    sqlite.prepare("INSERT INTO shows VALUES(?,?,?,?,?,?,?)").run(
      "s" + i,
      "drive" + i,
      name,
      JSON.stringify({
        ...v,
        aliases: i === 0 ? ["OP"] : [],
        cover: "",
        banner: "",
      }),
      Date.now(),
      0,
      i === 0 ? 1 : 0,
    );
    for (let e = 1; e <= 2; e++)
      sqlite
        .prepare(
          "INSERT INTO media(id,drive,show,parent,name,season,ep,kind,version,added) VALUES(?,?,?,?,?,1,?,'video','WebM 180p',?)",
        )
        .run(
          "m" + i + e,
          "private" + i + e,
          "s" + i,
          "parent" + i,
          "E0" + e + ".webm",
          e,
          Date.now(),
        );
  });
}
export async function serve(port = 0) {
  const { sqlite, env } = local();
  seed(sqlite);
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("/token"))
      return Response.json({ expires_in: 3600, access_token: "fake" });
    if (String(url).includes("googleapis.com/drive")) {
      const buf = readFileSync("tests/demo.webm"),
        range = opts.headers.Range;
      const start = Number(range?.match(/(\d+)-/)?.[1] || 0);
      return new Response(buf.subarray(start), {
        status: range ? 206 : 200,
        headers: {
          "Accept-Ranges": "bytes",
          "Content-Length": buf.length - start,
          ...(range
            ? {
                "Content-Range":
                  "bytes " + start + "-" + (buf.length - 1) + "/" + buf.length,
              }
            : {}),
        },
      });
    }
    throw Error("External requests disabled");
  };
  const server = createServer(async (req, res) => {
    try {
      const path = new URL(req.url, env.ORIGIN).pathname;
      if (path.startsWith("/api/")) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const r = await worker.fetch(
          new Request(env.ORIGIN + req.url, {
            method: req.method,
            headers: {
              ...req.headers,
              cookie: "__Host-okima=100" + (req.headers.cookie ? "; "+req.headers.cookie : ""),
            },
            body: chunks.length ? Buffer.concat(chunks) : undefined,
          }),
          env,
        );
        res.writeHead(r.status, Object.fromEntries(r.headers));
        res.end(Buffer.from(await r.arrayBuffer()));
      } else {
        const file =
          path !== "/" && existsSync("dist" + path) && path.includes(".")
            ? "dist" + path
            : "dist/index.html";
        res.setHeader(
          "Content-Type",
          {
            html: "text/html",
            css: "text/css",
            js: "application/javascript",
            png: "image/png",
            woff2: "font/woff2",
            webmanifest: "application/manifest+json",
          }[file.split(".").pop()] || "text/plain",
        );
        res.end(readFileSync(file));
      }
    } catch (e) {
      console.error(e);
      res.writeHead(500);
      res.end();
    }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  env.ORIGIN += ":" + server.address().port;
  return {
    url: env.ORIGIN,
    credentials: { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD },
    sqlite,
    close() {
      globalThis.fetch = real;
      server.close();
    },
  };
}
