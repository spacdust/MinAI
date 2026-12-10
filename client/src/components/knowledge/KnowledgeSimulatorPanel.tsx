import { useState, type FormEvent } from "react";
import { Bot, Loader2, Send, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api } from "@/services/api";

export function KnowledgeSimulatorPanel() {
  // Simulator state
  const [simAdTitle, setSimAdTitle] = useState("");
  const [simInput, setSimInput] = useState("");
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simMessages, setSimMessages] = useState<
    Array<{ role: "user" | "bot"; text: string; meta?: string }>
  >([]);

  const handleRunSim = async (e: FormEvent) => {
    e.preventDefault();
    const text = simInput.trim();
    if (!text || simLoading) return;

    setSimMessages((prev) => [...prev, { role: "user", text }]);
    setSimInput("");
    setSimLoading(true);
    setSimError(null);
    try {
      const res = await api.testLlmChat({
        message: text,
        adTitle: simAdTitle.trim() || undefined,
      });
      setSimMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: res.reply || "(Bot tidak mengembalikan teks)",
          meta: `${res.model} • ${res.tokensUsed} tokens${res.truncated ? " • ⚠️ Terpotong (naikkan Max Tokens)" : ""}`,
        },
      ]);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : "Simulasi gagal");
    } finally {
      setSimLoading(false);
    }
  };

  return (
        <Card className="lg:col-span-4">
          <CardHeader className="border-b border-border pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" />
                <CardTitle>Simulator Uji Coba</CardTitle>
              </div>
              {simMessages.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSimMessages([])}
                  className="h-7 text-xs"
                >
                  Bersihkan
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Uji jawaban AI berdasarkan pengetahuan produk yang sudah disimpan (simpan perubahan dulu sebelum tes).
            </p>
          </CardHeader>

          <CardContent className="flex flex-col gap-3 pt-4">
            <Input
              value={simAdTitle}
              onChange={(e) => setSimAdTitle(e.target.value)}
              placeholder="Opsional: Nama iklan FB (misal: Promo Box)"
              className="text-xs"
            />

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
          </CardContent>
        </Card>
  );
}
