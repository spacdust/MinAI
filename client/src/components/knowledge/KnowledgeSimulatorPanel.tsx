import { useState, type FormEvent } from "react";
import { Bot, CheckCircle2, Loader2, Play, Plus, RotateCcw, Send, Sparkles, Trash2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "@/services/api";
import { formatUsdCost } from "@/utils/currency";

interface BatchCaseResult {
  id: string;
  prompt: string;
  runIndex: number;
  reply: string;
  tokensUsed: number;
  costUsd: number;
  truncated: boolean;
  warnings: string[];
  error?: string;
}

const DEFAULT_BATCH_CASES = [
  "Harga berapa kak?",
  "Saya mau pesan 2 cup",
  "Nama: Budi, COD, 2 cup, Jl. Merdeka No. 10 Jakarta Selatan",
  "📍 Lokasi: https://maps.google.com/?q=-6.200000,106.816666",
  "Bisa kirim ke Bandung gak kak?",
];

function evaluateReplyChecks(reply: string, truncated: boolean): string[] {
  const warnings: string[] = [];
  if (!reply.trim()) {
    warnings.push("Balasan kosong");
    return warnings;
  }
  if (/\bsaya\b/i.test(reply)) {
    warnings.push('Menyebut kata "saya"');
  }
  if (/\*\*[^*\n]+\*\*/.test(reply)) {
    warnings.push("Format **bintang ganda**");
  }
  if (truncated) {
    warnings.push("Terpotong (Max Tokens)");
  }
  if (/```|<think|<\|/i.test(reply)) {
    warnings.push("Token/kode bocor");
  }
  return warnings;
}

export function KnowledgeSimulatorPanel() {
  const [mode, setMode] = useState<"single" | "batch">("single");

  // Single simulator state
  const [simAdTitle, setSimAdTitle] = useState("");
  const [simInput, setSimInput] = useState("");
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simMessages, setSimMessages] = useState<
    Array<{
      role: "user" | "bot";
      text: string;
      images?: Array<{ imageUrl: string; caption?: string }>;
      toolCalls?: string[];
      meta?: string;
    }>
  >([]);

  // Batch / consistency test state
  const [batchPromptsText, setBatchPromptsText] = useState(DEFAULT_BATCH_CASES.join("\n"));
  const [repeatCount, setRepeatCount] = useState<1 | 3>(1);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [batchResults, setBatchResults] = useState<BatchCaseResult[]>([]);

  const handleRunSim = async (e: FormEvent) => {
    e.preventDefault();
    const text = simInput.trim();
    if (!text || simLoading) return;

    const historySnapshot = simMessages.map((m) => ({ role: m.role, text: m.text }));
    setSimMessages((prev) => [...prev, { role: "user", text }]);
    setSimInput("");
    setSimLoading(true);
    setSimError(null);
    try {
      const res = await api.testLlmChat({
        message: text,
        adTitle: simAdTitle.trim() || undefined,
        history: historySnapshot,
      });
      setSimMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: res.reply || "(Bot tidak mengembalikan teks)",
          images: res.images,
          toolCalls: res.toolCalls,
          meta: `${res.model} • ${res.tokensUsed.toLocaleString("id-ID")} tokens • ${formatUsdCost(res.costUsd ?? 0)}${res.truncated ? " • ⚠️ Terpotong (naikkan Max Tokens)" : ""}`,
        },
      ]);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : "Simulasi gagal");
    } finally {
      setSimLoading(false);
    }
  };

  const handleRunBatch = async () => {
    const prompts = batchPromptsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
    if (prompts.length === 0 || batchRunning) return;

    const total = prompts.length * repeatCount;
    setBatchRunning(true);
    setBatchResults([]);
    setBatchProgress({ done: 0, total });

    let done = 0;
    for (let pIdx = 0; pIdx < prompts.length; pIdx++) {
      const prompt = prompts[pIdx];
      for (let r = 1; r <= repeatCount; r++) {
        try {
          const res = await api.testLlmChat({
            message: prompt,
            adTitle: simAdTitle.trim() || undefined,
          });
          const reply = res.reply || "";
          const warnings = evaluateReplyChecks(reply, Boolean(res.truncated));
          setBatchResults((prev) => [
            ...prev,
            {
              id: `${pIdx}-${r}`,
              prompt,
              runIndex: r,
              reply,
              tokensUsed: res.tokensUsed,
              costUsd: res.costUsd ?? 0,
              truncated: Boolean(res.truncated),
              warnings,
            },
          ]);
        } catch (err) {
          setBatchResults((prev) => [
            ...prev,
            {
              id: `${pIdx}-${r}`,
              prompt,
              runIndex: r,
              reply: "",
              tokensUsed: 0,
              costUsd: 0,
              truncated: false,
              warnings: ["Error API"],
              error: err instanceof Error ? err.message : "Gagal",
            },
          ]);
        }
        done += 1;
        setBatchProgress({ done, total });
      }
    }

    setBatchRunning(false);
  };

  return (
    <Card className="lg:col-span-4">
      <CardHeader className="border-b border-border pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <CardTitle>Simulator Uji Coba</CardTitle>
          </div>
          <div className="inline-flex rounded-md border border-border bg-secondary/40 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setMode("single")}
              className={`rounded px-2 py-1 font-medium transition-colors ${
                mode === "single"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Chat Tunggal
            </button>
            <button
              type="button"
              onClick={() => setMode("batch")}
              className={`rounded px-2 py-1 font-medium transition-colors ${
                mode === "batch"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              Uji Multi-Case
            </button>
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {mode === "single"
            ? "Uji jawaban AI berdasarkan pengetahuan yang sudah disimpan (klik Simpan & Aktifkan dulu sebelum tes)."
            : "Uji banyak skenario customer sekaligus (atau ulang 3×) untuk mengecek konsistensi aturan AI."}
        </p>
      </CardHeader>

      <CardContent className="flex flex-col gap-3 pt-4">
        <Input
          value={simAdTitle}
          onChange={(e) => setSimAdTitle(e.target.value)}
          placeholder="Opsional: Nama iklan FB (misal: Promo Box)"
          className="text-xs"
        />

        {mode === "single" ? (
          <>
            <div className="h-[340px] space-y-2.5 overflow-y-auto rounded-md border border-border bg-secondary/20 p-3">
              {simMessages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                  <Bot className="h-8 w-8 opacity-40" />
                  <p>Ketik pertanyaan simulasi di bawah untuk mengetes respon bot.</p>
                </div>
              ) : (
                simMessages.map((m, i) => (
                  <div
                    key={i}
                    className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
                        m.role === "user"
                          ? "bg-zinc-800 text-white"
                          : "border border-border bg-card text-foreground"
                      }`}
                    >
                      {m.toolCalls && m.toolCalls.length > 0 && (
                        <div className="mb-1.5 flex flex-wrap gap-1">
                          {m.toolCalls.map((tc) => (
                            <span
                              key={tc}
                              className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-primary"
                            >
                              ⚡ {tc}
                            </span>
                          ))}
                        </div>
                      )}
                      {m.images && m.images.length > 0 && (
                        <div className="mb-2 space-y-1.5">
                          {m.images.map((img, imgIdx) => (
                            <img
                              key={`${img.imageUrl}-${imgIdx}`}
                              src={img.imageUrl}
                              alt="Simulasi Produk"
                              className="max-h-40 rounded-md border border-border object-cover"
                            />
                          ))}
                        </div>
                      )}
                      <p className="whitespace-pre-wrap">{m.text}</p>
                      {m.meta && (
                        <p className="mt-1 text-[10px] text-muted-foreground">{m.meta}</p>
                      )}
                    </div>
                  </div>
                ))
              )}
              {simLoading && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> AI sedang mengetik...
                </div>
              )}
            </div>

            {simError && <p className="text-xs text-destructive">{simError}</p>}

            <div className="flex items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {["Harga promo berapa?", "Ongkir ke Bekasi?", "Mau pesan 2 box"].map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => setSimInput(chip)}
                    className="rounded-full border border-border bg-secondary/50 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    {chip}
                  </button>
                ))}
              </div>
              {simMessages.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSimMessages([])}
                  className="h-6 shrink-0 px-2 text-[11px]"
                >
                  Bersihkan
                </Button>
              )}
            </div>

            <form onSubmit={handleRunSim} className="flex gap-2">
              <Input
                value={simInput}
                onChange={(e) => setSimInput(e.target.value)}
                placeholder="Contoh: Harga 3 box berapa?"
                disabled={simLoading}
              />
              <Button type="submit" size="icon" disabled={simLoading || !simInput.trim()}>
                <Send className="h-4 w-4" />
              </Button>
            </form>
          </>
        ) : (
          <div className="space-y-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium text-muted-foreground">
                  Daftar Skenario Test (1 baris = 1 chat, maks 8)
                </label>
                <button
                  type="button"
                  onClick={() => setBatchPromptsText(DEFAULT_BATCH_CASES.join("\n"))}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                >
                  <RotateCcw className="h-3 w-3" /> Reset Contoh
                </button>
              </div>
              <Textarea
                rows={4}
                value={batchPromptsText}
                onChange={(e) => setBatchPromptsText(e.target.value)}
                placeholder="Tulis 1 pertanyaan customer per baris..."
                className="text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-md border border-border bg-secondary/40 p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setRepeatCount(1)}
                  className={`rounded px-2 py-1 font-medium ${
                    repeatCount === 1
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground"
                  }`}
                >
                  1× per case
                </button>
                <button
                  type="button"
                  onClick={() => setRepeatCount(3)}
                  className={`rounded px-2 py-1 font-medium ${
                    repeatCount === 3
                      ? "bg-background text-foreground shadow-xs"
                      : "text-muted-foreground"
                  }`}
                >
                  3× Konsistensi
                </button>
              </div>

              <Button
                type="button"
                size="sm"
                disabled={batchRunning}
                onClick={() => void handleRunBatch()}
                className="h-8 gap-1.5 text-xs"
              >
                {batchRunning ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Menguji {batchProgress?.done ?? 0}/{batchProgress?.total ?? 0}...
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" /> Jalankan Uji
                  </>
                )}
              </Button>
            </div>

            <div className="max-h-[290px] space-y-2 overflow-y-auto rounded-md border border-border bg-secondary/20 p-2.5">
              {batchResults.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  Klik <strong>Jalankan Uji</strong> untuk mengetes semua skenario sekaligus &amp; cek konsistensi aturan.
                </p>
              ) : (
                batchResults.map((res) => (
                  <div
                    key={res.id}
                    className="space-y-1.5 rounded-md border border-border bg-card p-2.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-semibold text-foreground">
                        {repeatCount > 1 ? `[#${res.runIndex}] ` : ""}
                        {res.prompt}
                      </p>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                          {res.tokensUsed.toLocaleString("id-ID")} tok • {formatUsdCost(res.costUsd)}
                        </span>
                        {res.warnings.length === 0 ? (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" /> Lolos
                          </span>
                        ) : (
                          <span className="inline-flex shrink-0 items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                            <AlertTriangle className="h-3 w-3" /> {res.warnings.join(", ")}
                          </span>
                        )}
                      </div>
                    </div>
                    {res.error ? (
                      <p className="text-[11px] text-destructive">{res.error}</p>
                    ) : (
                      <p className="whitespace-pre-wrap text-[11px] text-muted-foreground">
                        {res.reply || "(Kosong)"}
                      </p>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
