import type { StorageOverview } from "@/services/api";

export interface StorageBarSegment {
  key: string;
  label: string;
  bytes: number;
  dataBytes?: number;
  percentOfDisk: number;
  barColorClass: string;
  dotColorClass: string;
  isSystem: boolean;
  isCurrent: boolean;
  port?: number;
}

const INSTANCE_PALETTE = [
  { bar: "bg-emerald-500", dot: "bg-emerald-500" },
  { bar: "bg-sky-500", dot: "bg-sky-500" },
  { bar: "bg-violet-500", dot: "bg-violet-500" },
  { bar: "bg-amber-500", dot: "bg-amber-500" },
  { bar: "bg-rose-500", dot: "bg-rose-500" },
  { bar: "bg-cyan-500", dot: "bg-cyan-500" },
  { bar: "bg-indigo-500", dot: "bg-indigo-500" },
  { bar: "bg-pink-500", dot: "bg-pink-500" },
];

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatStorageCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function buildStorageSegments(overview: StorageOverview): StorageBarSegment[] {
  const totalDisk = overview.disk.supported && overview.disk.totalBytes > 0 ? overview.disk.totalBytes : 0;
  const instances = overview.breakdown?.instances ?? [];
  const systemBytes =
    overview.breakdown?.systemBytes ??
    (totalDisk > 0 ? Math.max(0, overview.disk.usedBytes - overview.minaiTotalBytes) : 0);

  const denominator =
    totalDisk > 0
      ? totalDisk
      : Math.max(1, systemBytes + instances.reduce((s, inst) => s + inst.totalBytes, 0));

  const segments: StorageBarSegment[] = [];

  if (systemBytes > 0) {
    segments.push({
      key: "system",
      label: "System & Lainnya",
      bytes: systemBytes,
      percentOfDisk: Math.min(100, (systemBytes / denominator) * 100),
      barColorClass: "bg-slate-400 dark:bg-slate-500",
      dotColorClass: "bg-slate-400 dark:bg-slate-500",
      isSystem: true,
      isCurrent: false,
    });
  }

  instances.forEach((inst, idx) => {
    const color = INSTANCE_PALETTE[idx % INSTANCE_PALETTE.length];
    segments.push({
      key: inst.id,
      label: inst.name,
      bytes: inst.totalBytes,
      dataBytes: inst.dataBytes,
      percentOfDisk: Math.min(100, (inst.totalBytes / denominator) * 100),
      barColorClass: color.bar,
      dotColorClass: color.dot,
      isSystem: false,
      isCurrent: inst.isCurrent,
      port: inst.port,
    });
  });

  if (segments.length === 0 && overview.disk.usedBytes > 0) {
    segments.push({
      key: "used",
      label: "Terpakai",
      bytes: overview.disk.usedBytes,
      percentOfDisk: overview.disk.usedPercent,
      barColorClass: "bg-emerald-500",
      dotColorClass: "bg-emerald-500",
      isSystem: false,
      isCurrent: true,
    });
  }

  return segments;
}
