#!/usr/bin/env node
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const progressFilePath = path.join(rootDir, "data", "update-progress.json");
const fallbackHtmlPath = path.join(rootDir, "deploy", "nginx-502-updating.html");

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) continue;
    const eqIdx = token.indexOf("=");
    if (eqIdx > 0) {
      args[token.slice(2, eqIdx)] = token.slice(eqIdx + 1);
    } else {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        args[key] = next;
        i += 1;
      } else {
        args[key] = "true";
      }
    }
  }
  return args;
}

function readProgress() {
  try {
    if (!fs.existsSync(progressFilePath)) return null;
    const raw = fs.readFileSync(progressFilePath, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeProgress(patch) {
  fs.mkdirSync(path.dirname(progressFilePath), { recursive: true });
  const prev = readProgress();
  const now = Date.now();
  const isContinuingActive = Boolean(prev && prev.active === true);
  const preserveStartedAt =
    isContinuingActive && prev.startedAt
      ? Number(prev.startedAt)
      : now;

  const next = {
    id: (isContinuingActive && prev.id) || `upd-${preserveStartedAt}`,
    active: patch.active !== undefined ? patch.active : true,
    trigger: patch.trigger || (prev && prev.trigger) || "cli",
    phase: patch.phase || (prev && prev.phase) || "building_client",
    step: Number(patch.step ?? (prev && prev.step) ?? 2),
    progress: Math.max(0, Math.min(100, Number(patch.progress ?? (prev && prev.progress) ?? 0))),
    label: patch.label ?? (prev && prev.label) ?? "Memperbarui aplikasi...",
    ...(patch.detail !== undefined
      ? patch.detail
        ? { detail: patch.detail }
        : {}
      : prev && prev.detail
        ? { detail: prev.detail }
        : {}),
    ...(patch.fromCommit || (prev && prev.fromCommit)
      ? { fromCommit: patch.fromCommit || prev.fromCommit }
      : {}),
    ...(patch.targetCommit || (prev && prev.targetCommit)
      ? { targetCommit: patch.targetCommit || prev.targetCommit }
      : {}),
    ...(patch.error ? { error: patch.error } : {}),
    startedAt: preserveStartedAt,
    updatedAt: now,
    ...(patch.active === false ? { finishedAt: now } : {}),
  };

  const tmpPath = `${progressFilePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(next, null, 2), "utf-8");
  fs.renameSync(tmpPath, progressFilePath);
  return next;
}

const args = parseArgs(process.argv.slice(2));

if (args.set === "true") {
  writeProgress({
    ...(args.active !== undefined ? { active: args.active === "true" } : {}),
    ...(args.trigger !== undefined ? { trigger: args.trigger } : {}),
    ...(args.phase !== undefined ? { phase: args.phase } : {}),
    ...(args.step !== undefined ? { step: Number(args.step) } : {}),
    ...(args.progress !== undefined ? { progress: Number(args.progress) } : {}),
    ...(args.label !== undefined ? { label: args.label } : {}),
    ...(args.detail !== undefined ? { detail: args.detail } : {}),
    ...(args.fromCommit !== undefined ? { fromCommit: args.fromCommit } : {}),
    ...(args.targetCommit !== undefined ? { targetCommit: args.targetCommit } : {}),
    ...(args.error !== undefined ? { error: args.error } : {}),
  });
  process.exit(0);
}

if (args.serve === "true") {
  const port = Math.max(1, Number(args.port) || 3001);
  const stopFile = args["stop-file"] ? path.resolve(args["stop-file"]) : "";

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];

    if (urlPath === "/api/system/update-progress") {
      const current = readProgress() || {
        active: true,
        phase: "pulling",
        step: 2,
        progress: 22,
        label: "Menyiapkan pembaruan server MinAI...",
        startedAt: Date.now(),
        updatedAt: Date.now(),
      };
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, max-age=0",
      });
      res.end(JSON.stringify(current));
      return;
    }

    if (urlPath === "/api/health") {
      const current = readProgress();
      res.writeHead(503, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store, max-age=0",
      });
      res.end(JSON.stringify({ ok: false, updating: true, progress: current }));
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, max-age=0",
    });
    if (fs.existsSync(fallbackHtmlPath)) {
      res.end(fs.readFileSync(fallbackHtmlPath, "utf-8"));
    } else {
      res.end(
        "<!doctype html><html><body><h2>MinAI sedang diperbarui...</h2><script>setTimeout(()=>location.reload(),2000)</script></body></html>"
      );
    }
  });

  const shutdown = () => {
    try {
      server.close(() => process.exit(0));
      server.closeAllConnections?.();
    } catch {
      process.exit(0);
    }
    setTimeout(() => process.exit(0), 1000).unref();
  };

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  if (stopFile) {
    const watchTimer = setInterval(() => {
      if (fs.existsSync(stopFile)) {
        clearInterval(watchTimer);
        shutdown();
      }
    }, 150);
    watchTimer.unref();
  }

  // Failsafe auto-exit after 15 minutes so it can never orphan a port forever
  setTimeout(shutdown, 15 * 60_000).unref();

  server.on("error", () => {
    // Port may already be in use or race during shutdown — exit cleanly without breaking build
    process.exit(0);
  });

  server.listen(port, "127.0.0.1");
}
