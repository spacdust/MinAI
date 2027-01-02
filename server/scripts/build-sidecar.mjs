import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");
const sidecarDir = path.join(rootDir, "wa-sidecar");
const binaryName = process.platform === "win32" ? "wa-sidecar.exe" : "wa-sidecar";
const outputPath = path.join(sidecarDir, binaryName);

if (!fs.existsSync(sidecarDir)) {
  process.exit(0);
}

function getLatestMtimeMs(dir) {
  let maxMtime = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    if (
      entry.name.endsWith(".go") ||
      entry.name === "go.mod" ||
      entry.name === "go.sum"
    ) {
      const st = fs.statSync(path.join(dir, entry.name));
      if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
    }
  }
  return maxMtime;
}

const binaryExists = fs.existsSync(outputPath);
const binMtime = binaryExists ? fs.statSync(outputPath).mtimeMs : 0;
const srcMtime = getLatestMtimeMs(sidecarDir);

if (binaryExists && binMtime >= srcMtime) {
  console.log(`[build-sidecar] ${binaryName} up to date`);
  process.exit(0);
}

let hasGo = false;
try {
  execFileSync("go", ["version"], { stdio: "ignore" });
  hasGo = true;
} catch {
  hasGo = false;
}

if (!hasGo) {
  if (binaryExists) {
    console.warn(`[build-sidecar] Go compiler not found; keeping prebuilt ${binaryName}`);
    process.exit(0);
  }
  console.warn(
    `[build-sidecar] Go compiler not found and ${binaryName} is missing; runtime will fall back to WA_ENGINE=baileys unless Go builds wa-sidecar.`
  );
  process.exit(0);
}

console.log(`[build-sidecar] Building ${binaryName} with Go...`);
execFileSync("go", ["build", "-o", outputPath, "."], {
  cwd: sidecarDir,
  stdio: "inherit",
});
console.log(`[build-sidecar] Built ${outputPath}`);
