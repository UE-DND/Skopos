import { createHash } from "node:crypto";
import { ByteStreamReader } from "./byteStreamReader.ts";

export interface ParseTarStreamOptions {
  shouldBufferEntry: (info: { path: string; size: number; commitSha: string | null }) => boolean;
  onEntry: (result: {
    path: string;
    size: number;
    sha: string;
    bytes: Buffer | null;
    commitSha: string | null;
  }) => Promise<void> | void;
}

const TAR_BLOCK_SIZE = 512;

// GitHub exports short metadata records even when files stay unbuffered.
const MAX_METADATA_SIZE = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function verifyHeader(block: Buffer): void {
  const expected = parseTarNumber(block, 148, 156);
  let sum = 0;
  let signed = 0;
  for (let index = 0; index < block.length; index++) {
    const byte = index >= 148 && index < 156 ? 32 : block[index];
    sum += byte;
    signed += byte < 128 ? byte : byte - 256;
  }
  if (expected !== sum && expected !== signed) {
    throw new Error("Invalid tar header checksum");
  }
}

function readTarString(block: Buffer, start: number, end: number): string {
  const slice = block.subarray(start, end);
  const zeroIdx = slice.indexOf(0);
  return decoder.decode(zeroIdx === -1 ? slice : slice.subarray(0, zeroIdx));
}

function parseTarNumber(block: Buffer, start: number, end: number): number {
  const first = block[start];
  if ((first & 0x80) !== 0) {
    let value = BigInt(first & 0x7f);
    for (let i = start + 1; i < end; i += 1) {
      value = (value << 8n) | BigInt(block[i]);
    }
    const numeric = Number(value);
    if (!Number.isSafeInteger(numeric)) {
      throw new Error("Tar base-256 size exceeds safe integer range");
    }
    return numeric;
  }
  const raw = readTarString(block, start, end).trim();
  if (raw.length === 0) {
    return 0;
  }
  if (!/^[0-7]+$/u.test(raw)) {
    throw new Error(`Invalid tar octal number: ${raw}`);
  }
  const parsed = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`Tar octal number exceeds safe integer range: ${raw}`);
  }
  return parsed;
}

function parsePaxRecords(payload: Buffer): Record<string, string> {
  const records: Record<string, string> = Object.create(null);
  let offset = 0;
  while (offset < payload.length) {
    const spaceIdx = payload.indexOf(32, offset);
    const length = spaceIdx === -1 ? "" : payload.toString("latin1", offset, spaceIdx);
    const size = /^\d+$/u.test(length) ? Number(length) : NaN;
    const end = offset + size;
    if (
      !Number.isSafeInteger(size) ||
      end <= spaceIdx + 1 ||
      end > payload.length ||
      payload[end - 1] !== 10
    ) {
      throw new Error("Invalid PAX metadata record");
    }
    const line = decoder.decode(payload.subarray(spaceIdx + 1, end - 1));
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) {
      throw new Error("Invalid PAX metadata key");
    }
    records[line.slice(0, eqIdx)] = line.slice(eqIdx + 1);
    offset = end;
  }
  return records;
}

/** Streams a POSIX/ustar/PAX/GNU tar archive with O(1) memory for skipped or oversized entries. */
export async function parseTarStream(
  source: AsyncIterable<Uint8Array>,
  options: ParseTarStreamOptions,
): Promise<{ commitSha: string | null }> {
  const reader = new ByteStreamReader(source);
  let globalCommitSha: string | null = null;
  let nextPaxAttrs: Record<string, string> | null = null;
  let nextGnuLongName: string | null = null;

  while (true) {
    const header = await reader.readExact(TAR_BLOCK_SIZE);
    if (header.every((b) => b === 0)) {
      const second = await reader.readExact(TAR_BLOCK_SIZE);
      if (second.some((byte) => byte !== 0) || nextPaxAttrs !== null || nextGnuLongName !== null) {
        throw new Error("Invalid tar end marker");
      }
      await reader.finish(true);
      break;
    }

    verifyHeader(header);
    const typeFlag = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    const metadata = typeFlag === "g" || typeFlag === "x" || typeFlag === "L" || typeFlag === "K";
    let entrySize = parseTarNumber(header, 124, 136);
    const paxSizeRaw = metadata ? undefined : nextPaxAttrs?.["size"];
    if (paxSizeRaw !== undefined) {
      if (!/^\d+$/u.test(paxSizeRaw) || !Number.isSafeInteger(Number.parseInt(paxSizeRaw, 10))) {
        throw new Error(`Invalid PAX entry size: ${paxSizeRaw}`);
      }
      entrySize = Number.parseInt(paxSizeRaw, 10);
    }
    const padding = (TAR_BLOCK_SIZE - (entrySize % TAR_BLOCK_SIZE)) % TAR_BLOCK_SIZE;

    if (metadata) {
      if (entrySize > MAX_METADATA_SIZE) {
        throw new Error("Tar metadata exceeds 1 MiB");
      }
      const payload = await reader.readExact(entrySize);
      await reader.readExact(padding);
      if (typeFlag === "g") {
        const comment = parsePaxRecords(payload)["comment"]?.trim();
        if (comment !== undefined && /^[0-9a-f]{40}$/iu.test(comment)) {
          globalCommitSha = comment.toLowerCase();
        }
      } else if (typeFlag === "x") {
        nextPaxAttrs = { ...(nextPaxAttrs ?? {}), ...parsePaxRecords(payload) };
      } else if (typeFlag === "L") {
        nextGnuLongName = decoder.decode(payload).replace(/\0+$/u, "");
      }
      continue;
    }

    let entryPath = nextPaxAttrs?.["path"] ?? nextGnuLongName;
    nextPaxAttrs = null;
    nextGnuLongName = null;

    if (typeFlag !== "0" && typeFlag !== "7") {
      await reader.streamBytes(entrySize, () => {});
      await reader.readExact(padding);
      continue;
    }
    if (entryPath === null) {
      // GNU headers use the ustar prefix area for timestamps and sparse metadata.
      const prefix =
        header.toString("latin1", 257, 263) === "ustar\0" ? readTarString(header, 345, 500) : "";
      const name = readTarString(header, 0, 100);
      entryPath = prefix === "" ? name : `${prefix}/${name}`;
    }

    const shouldBuffer = options.shouldBufferEntry({
      path: entryPath,
      size: entrySize,
      commitSha: globalCommitSha,
    });
    const shaHash = createHash("sha1").update(`blob ${entrySize}\0`);
    const bytes = shouldBuffer ? await reader.readExact(entrySize) : null;
    if (bytes === null) {
      await reader.streamBytes(entrySize, (chunk) => shaHash.update(chunk));
    } else {
      shaHash.update(bytes);
    }
    await reader.readExact(padding);

    await options.onEntry({
      path: entryPath,
      size: entrySize,
      sha: shaHash.digest("hex"),
      bytes,
      commitSha: globalCommitSha,
    });
  }

  return { commitSha: globalCommitSha };
}
