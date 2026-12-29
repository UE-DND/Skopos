import fs from "fs";
import path from "path";
import { toSafeBranchKey } from "../src/shared/staticSnapshot.ts";
import { findDirectoryReadme } from "../src/shared/directoryReadme.ts";
import {
  CONFIG_DEFAULTS,
  resolveConfiguredRepoSpec,
  resolvePublicAppConfig,
} from "../src/shared/repoConfig.ts";
import type { GitHubContent, InitialContentHydrationPayload } from "../src/types/github.ts";
import { resolveRepoRoot } from "./utils/paths.ts";
import { collectTokens, loadEnvFiles, loadSkoposConfigFile, serializeJson } from "./utils/env.ts";

const rootDir = resolveRepoRoot(import.meta.url);
const outputDir = path.join(rootDir, "public", "initial-content");
if (process.argv[2] !== "--vite-env") {
  loadEnvFiles(rootDir);
}

const fileConfig = loadSkoposConfigFile(rootDir);
const configuredRepo = resolveConfiguredRepoSpec(process.env, fileConfig);
const owner = configuredRepo?.owner ?? "";
const repo = configuredRepo?.name ?? "";
const branch = configuredRepo?.branch ?? CONFIG_DEFAULTS.OMITTED_BRANCH_FALLBACK;
const tokens = collectTokens();

async function fetchWithTokens(url: string, accept: string): Promise<Response> {
  let attempt = 0;
  let response: Response;
  do {
    const token = tokens[attempt] ?? "";
    response = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(15_000),
      headers: {
        Accept: accept,
        "User-Agent": "Skopos",
        ...(token.length > 0 ? { Authorization: `token ${token}` } : {}),
      },
    });
    if (response.status === 200) {
      return response;
    }
    await response.body?.cancel();
    attempt += 1;
  } while (
    attempt < tokens.length &&
    (response.status === 401 || response.status === 403 || response.status === 429)
  );
  throw new Error(`Request failed: ${response.status} ${response.statusText}`);
}

function isDirectoryEntry(v: unknown): v is GitHubContent {
  if (typeof v !== "object" || v === null) {
    return false;
  }
  const r = v as Record<string, unknown>;
  return (
    typeof r["name"] === "string" &&
    typeof r["type"] === "string" &&
    typeof r["path"] === "string" &&
    typeof r["sha"] === "string"
  );
}

async function writeOutput(payload: InitialContentHydrationPayload | null): Promise<void> {
  await fs.promises.rm(outputDir, { recursive: true, force: true });
  await fs.promises.mkdir(outputDir, { recursive: true });

  const generatedAt = new Date().toISOString();
  const branches: Record<string, { payloadPath: string }> = Object.create(null);
  if (payload !== null) {
    const fileName = `payload-${toSafeBranchKey(payload.branch)}.json`;
    payload.generatedAt = generatedAt;
    branches[payload.branch] = { payloadPath: `/initial-content/${fileName}` };
    await fs.promises.writeFile(path.join(outputDir, fileName), serializeJson(payload), "utf8");
  }
  await fs.promises.writeFile(
    path.join(outputDir, "manifest.json"),
    serializeJson({ version: 1, generatedAt, repo: { owner, name: repo }, branches }),
    "utf8",
  );
}

async function run(): Promise<void> {
  if (configuredRepo === null) {
    console.warn("[hydration] Missing GITHUB_REPO, writing null payload.");
    await writeOutput(null);
    return;
  }

  let contents: unknown;
  try {
    const res = await fetchWithTokens(
      `https://api.github.com/repos/${owner}/${repo}/contents?ref=${encodeURIComponent(branch)}`,
      "application/vnd.github.v3+json",
    );
    contents = await res.json();
  } catch (error) {
    console.warn("[hydration] GitHub API fetch failed, writing null payload.", error);
    await writeOutput(null);
    return;
  }

  if (!Array.isArray(contents)) {
    console.warn("[hydration] Unexpected non-array contents response, writing null payload.");
    await writeOutput(null);
    return;
  }

  const { features, data } = resolvePublicAppConfig({ env: process.env, fileConfig });
  const entries = contents.filter(isDirectoryEntry);
  if (entries.length !== contents.length) {
    console.warn("[hydration] Incomplete directory, skipping preload.");
    await writeOutput(null);
    return;
  }
  for (const item of entries) {
    if (typeof item.download_url === "string") {
      item.download_url = item.download_url.replace(/[?#].*$/u, "");
    }
  }
  const readmeItem = findDirectoryReadme(
    entries,
    features.homepageFilter.enabled ? features.homepageFilter.allowedFileTypes : [],
  );
  const readmePath = readmeItem?.path ?? "";
  const readmeSha = readmeItem?.sha ?? "";
  let readmeContent: string | null = null;

  // Fetch the blob listed in the directory even if the branch moves during the build.
  if (
    /^[a-f0-9]{40}$/iu.test(readmeSha) &&
    readmeItem?.size !== undefined &&
    readmeItem.size <= data.maxTextPreviewBytes
  ) {
    try {
      const res = await fetchWithTokens(
        `https://api.github.com/repos/${owner}/${repo}/git/blobs/${readmeSha}`,
        "application/vnd.github.raw+json",
      );
      const bytes = await res.bytes();
      if (bytes.length === readmeItem.size) {
        readmeContent = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      }
    } catch (error) {
      console.warn("[hydration] README fetch failed, skipping.", error);
    }
  }

  await writeOutput({
    version: 1,
    generatedAt: "",
    branch,
    repo: { owner, name: repo },
    directories: [{ path: "", contents: entries }],
    files:
      readmeContent !== null
        ? [
            {
              path: readmePath,
              downloadUrl:
                typeof readmeItem?.download_url === "string" ? readmeItem.download_url : null,
              sha: readmeSha,
              content: readmeContent,
              encoding: "utf-8",
            },
          ]
        : [],
    metadata: { allowReadmeHydration: true, readmePath, readmeSha },
  });
  console.log("[hydration] Initial content generated.");
}

await run();
