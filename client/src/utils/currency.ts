export function formatUsdCost(usd: number | undefined | null): string {
  const n = Number(usd ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "$0.00";
  if (n < 0.0001) return `$${n.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`;
  if (n < 0.01) return `$${n.toFixed(5).replace(/0+$/, "").replace(/\.$/, ".00")}`;
  if (n < 1) return `$${n.toFixed(4)}`;
  return `$${n.toFixed(2)}`;
}
