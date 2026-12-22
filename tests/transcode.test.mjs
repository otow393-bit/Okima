import { test } from "node:test";
import { execFileSync as run } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { playlist } from "../stream.mjs";
test("FFmpeg multiple resolutions, Japanese and English, metadata, decoding", () => {
  const d = mkdtempSync(join(tmpdir(), "okima-")),
    out = join(d, "hls"),
    src = join(d, "test.mkv");
  try {
    run("ffmpeg", [
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=1280x720:rate=10",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=880",
      "-map",
      "0:v",
      "-map",
      "1:a",
      "-map",
      "2:a",
      "-metadata:s:a:0",
      "language=jpn",
      "-metadata:s:a:1",
      "language=eng",
      "-t",
      "1.5",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      src,
    ]);
    run("python3", ["tools/prepare.py", src, out, "S01E02"]);
    const read = (name) => readFileSync(join(out, name), "utf8");
    for (const f of readdirSync(out).filter((x) => x.endsWith(".m3u8")))
      playlist(read(f));
    const master = read("S01E02.m3u8");
    for (const value of ["480", "720", 'LANGUAGE="en"', 'LANGUAGE="ja"'])
      assert.ok(master.includes(value));
    assert.match(JSON.parse(read("S01E02.okima.json")).descr, /1280x720/);
    run("ffmpeg", [
      "-v",
      "error",
      "-i",
      join(out, "S01E02.m3u8"),
      "-f",
      "null",
      "-",
    ]);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});
