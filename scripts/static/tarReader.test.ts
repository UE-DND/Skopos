import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { parseTarStream } from "./tarReader.ts";
import { readRemoteTarballBranch } from "./sources.ts";

function record(path: string, data: string, type = "0", size = Buffer.byteLength(data)) {
  const header = Buffer.alloc(512);
  header.write(path);
  header.write(size.toString(8).padStart(11, "0"), 124);
  header.write(type, 156);
  header.write("ustar", 257);
  header.fill(32, 148, 156);
  const checksum = header.reduce((total, byte) => total + byte, 0);
  header.write(checksum.toString(8).padStart(6, "0") + "\0 ", 148);
  const body = Buffer.from(data);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}

function pax(value: string) {
  const length = Buffer.byteLength(value) + 2;
  let size = length;
  while (size !== length + String(size).length) {
    size = length + String(size).length;
  }
  return `${size} ${value}\n`;
}

const end = Buffer.alloc(1024);
const file = record("repo/file", "hello");
const options = { shouldBufferEntry: () => true, onEntry: () => {} };

describe("static archive import", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("honors byte-counted UTF-8 paths and size overrides across split metadata blocks", async () => {
    const archive = Buffer.concat([
      record("pax_global_header", pax(`comment=${"a".repeat(40)}`), "g"),
      record("attrs", pax("size=5"), "x"),
      record("attrs", pax("path=repo/图 #1"), "x"),
      record("fallback", "hello", "0", 0),
      record("repo/ignored", "", "2"),
      record("repo/large", "z".repeat(5000)),
      record("repo/empty", ""),
      end,
    ]);
    async function* chunks() {
      for (let i = 0; i < archive.length; i += 37) {
        yield archive.subarray(i, i + 37);
      }
    }
    const entries: unknown[] = [];
    const result = await parseTarStream(chunks(), {
      shouldBufferEntry: ({ size }) => size < 1024,
      onEntry: ({ path, bytes, sha }) => {
        entries.push({ path, bytes: bytes?.toString() ?? null, sha });
      },
    });
    expect(result.commitSha).toBe("a".repeat(40));
    expect(entries).toEqual([
      { path: "repo/图 #1", bytes: "hello", sha: "b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0" },
      { path: "repo/large", bytes: null, sha: expect.stringMatching(/^[a-f0-9]{40}$/u) },
      { path: "repo/empty", bytes: "", sha: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391" },
    ]);
  });

  it.each([
    [Buffer.concat([file, end.subarray(512)]), /EOF/],
    [Buffer.concat([file, end, file]), /end marker/],
    [Buffer.concat([file, end.subarray(512), file]), /end marker/],
    [Buffer.concat([record("attrs", pax("path=unused"), "x"), end]), /end marker/],
    [record("attrs", "", "L", 2 ** 21), /metadata exceeds/],
    [record("attrs", "6 abc\n", "x"), /metadata key/],
    [record("attrs", "+7 x=y\n", "x"), /metadata record/],
    [file.subarray(0, 514), /EOF/],
  ] as const)("rejects malformed archives (case %#)", async (data, expected) => {
    await expect(parseTarStream(Readable.from(data), options)).rejects.toThrow(expected);
  });

  it("rejects a corrupted file header before accepting the entry", async () => {
    const data = Buffer.concat([file, end]);
    data[0] = 120;
    await expect(parseTarStream(Readable.from(data), options)).rejects.toThrow(/checksum/);
  });

  it("propagates a missing gzip trailer even after receiving the full tar payload", async () => {
    const compressed = gzipSync(Buffer.concat([file, end]));
    vi.stubGlobal("fetch", async () => new Response(compressed.subarray(0, -4)));
    await expect(
      readRemoteTarballBranch(
        {
          owner: "o",
          repo: "r",
          branch: "main",
          maxFileSize: 0,
          filesUrlPath: "",
          filesOutputDir: "",
          remoteExtensions: new Set(),
          excludePatterns: [],
          remoteRefStrategy: "commit",
        },
        [],
      ),
    ).rejects.toMatchObject({ code: "Z_BUF_ERROR" });
  });
});
