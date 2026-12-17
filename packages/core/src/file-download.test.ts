import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { readDownloadChunk, FILE_DOWNLOAD_CHUNK_BYTES } from "./file-download.js";
import { readProjectFile } from "./files.js";

test("binary reads preserve bytes across bounded chunks, metadata, empty files and changes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-download-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bytes = randomBytes(FILE_DOWNLOAD_CHUNK_BYTES * 3 + 17);
  const path = join(dir, "instalador ação.apk");
  await writeFile(path, bytes);
  const info = await readDownloadChunk({ path, offset: 0, length: 0 });
  assert.equal(info.data, ""); assert.equal(info.size, bytes.length);
  assert.equal(info.name, "instalador ação.apk");
  const parts: Buffer[] = [];
  for (let offset = 0; offset < bytes.length; offset += FILE_DOWNLOAD_CHUNK_BYTES) {
    const chunk = await readDownloadChunk({ path, offset, length: FILE_DOWNLOAD_CHUNK_BYTES, expected: info });
    parts.push(Buffer.from(chunk.data, "base64"));
  }
  assert.deepEqual(Buffer.concat(parts), bytes);
  assert.equal(readProjectFile(path).binary, true);
  assert.equal(readProjectFile(path).content, undefined);
  await writeFile(path, "new version");
  await assert.rejects(readDownloadChunk({ path, offset: 0, length: 1, expected: info }), /alterado/);
  await writeFile(path, "");
  assert.equal((await readDownloadChunk({ path, offset: 0, length: 10 })).data, "");
  for (const [offset, length] of [[-1, 1], [0.5, 1], [0, -1], [0, FILE_DOWNLOAD_CHUNK_BYTES + 1], [1, 1]]) {
    await assert.rejects(readDownloadChunk({ path, offset, length }));
  }
  await assert.rejects(readDownloadChunk({ path: dir, offset: 0, length: 0 }));
  await assert.rejects(readDownloadChunk({ path: join(dir, "missing"), offset: 0, length: 0 }));
  const unknown = join(dir, "no-extension");
  await writeFile(unknown, Buffer.from([0xff, 0x80, 0x01]));
  assert.equal(readProjectFile(unknown).binary, true);
  await writeFile(unknown, "texto UTF-8: ação");
  assert.equal(readProjectFile(unknown).content, "texto UTF-8: ação");
});
