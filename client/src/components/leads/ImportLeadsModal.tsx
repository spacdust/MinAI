import { useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Upload, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useBackHandler } from "@/lib/mobileBackNav";
import { api } from "@/services/api";

interface ParsedLeadRow {
  name: string;
  phone: string;
  city?: string;
  notes?: string;
}

function normalizePhoneDigits(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) return `62${digits.slice(1)}`;
  if (digits.startsWith("8")) return `62${digits}`;
  return digits;
}

function parseVcfText(text: string): ParsedLeadRow[] {
  const results: ParsedLeadRow[] = [];
  const seenPhones = new Set<string>();
  const cards = text.split(/BEGIN:VCARD/i).slice(1);

  for (const card of cards) {
    // Unfold folded vCard lines (CRLF/LF followed by space or tab)
    const unfolded = card.replace(/\r?\n[ \t]/g, "");
    const lines = unfolded.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    let fullName = "";
    let structuredName = "";
    let notes = "";
    const phones: string[] = [];

    for (const line of lines) {
      if (/^END:VCARD/i.test(line)) break;
      const colonIdx = line.indexOf(":");
      if (colonIdx === -1) continue;
      const rawKey = line.slice(0, colonIdx).toUpperCase();
      const rawVal = line.slice(colonIdx + 1).trim();
      if (!rawVal) continue;

      if (rawKey === "FN" || rawKey.startsWith("FN;")) {
        fullName = rawVal.replace(/\\n/g, " ").replace(/\\,/g, ",").trim();
      } else if (rawKey === "N" || rawKey.startsWith("N;")) {
        const parts = rawVal.split(";").map((p) => p.trim()).filter(Boolean);
        structuredName = parts.reverse().join(" ").trim();
      } else if (rawKey === "NOTE" || rawKey.startsWith("NOTE;")) {
        notes = rawVal.replace(/\\n/g, " ").replace(/\\,/g, ",").trim();
      } else if (rawKey === "TEL" || rawKey.startsWith("TEL;")) {
        const normalized = normalizePhoneDigits(rawVal);
        if (normalized && normalized.length >= 8 && normalized.length <= 16) {
          phones.push(normalized);
        }
      }
    }

    const name = fullName || structuredName;
    for (const phone of phones) {
      if (seenPhones.has(phone)) continue;
      seenPhones.add(phone);
      results.push({ name, phone, ...(notes ? { notes } : {}) });
    }
  }

  return results;
}

function parseImportText(text: string): ParsedLeadRow[] {
  if (/BEGIN:VCARD/i.test(text)) {
    return parseVcfText(text);
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const results: ParsedLeadRow[] = [];
  const seenPhones = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sep = line.includes("\t") ? "\t" : line.includes(";") ? ";" : ",";
    const cols = line
      .split(sep)
      .map((c) => c.replace(/^["']|["']$/g, "").trim());

    // Skip header row
    if (
      i === 0 &&
      cols.some((c) => /^(nama|name|nomor|no|phone|hp|whatsapp|wa)$/i.test(c))
    ) {
      continue;
    }

    let name = "";
    let phone = "";
    let city = "";
    let notes = "";

    if (cols.length === 1) {
      phone = normalizePhoneDigits(cols[0]);
    } else {
      const col0Digits = cols[0].replace(/\D/g, "");
      const col1Digits = cols[1].replace(/\D/g, "");
      if (col0Digits.length >= 8 && col1Digits.length < 8) {
        phone = normalizePhoneDigits(cols[0]);
        name = cols[1] ?? "";
      } else {
        name = cols[0] ?? "";
        phone = normalizePhoneDigits(cols[1] ?? "");
      }
      if (cols[2]) city = cols[2];
      if (cols[3]) notes = cols[3];
    }

    if (!phone || phone.length < 8 || phone.length > 16) continue;
    if (seenPhones.has(phone)) continue;
    seenPhones.add(phone);
    results.push({ name, phone, ...(city ? { city } : {}), ...(notes ? { notes } : {}) });
  }
  return results;
}

export function ImportLeadsModal({
  open,
  onClose,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}) {
  useBackHandler(open, () => {
    if (!importing) onClose();
  });
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [rawText, setRawText] = useState("");
  const [importing, setImporting] = useState(false);

  const parsedRows = useMemo(() => parseImportText(rawText), [rawText]);

  if (!open || typeof document === "undefined") return null;

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    try {
      const text = await file.text();
      setRawText(text);
    } catch {
      toast({ type: "error", title: "Gagal membaca file" });
    }
  };

  const handleImport = async () => {
    if (parsedRows.length === 0 || importing) return;
    setImporting(true);
    try {
      const res = await api.importLeads(parsedRows);
      toast({
        type: "success",
        title: "Import kontak selesai",
        description: `${res.importedCount} kontak baru ditambahkan, ${res.updatedCount} diperbarui, ${res.skippedCount} dilewati.`,
      });
      setRawText("");
      onImported();
      onClose();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengimport kontak",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setImporting(false);
    }
  };

  return createPortal(
    <div className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
      <div className="animate-sheet-up flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-2xl border border-border bg-card shadow-2xl pb-safe sm:rounded-xl sm:pb-0">
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30 sm:hidden" />
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" />
            <div>
              <h3 className="text-sm font-semibold">Import Kontak Pelanggan</h3>
              <p className="text-[11px] text-muted-foreground">
                Unggah file CSV, TXT, atau VCF (vCard) atau tempel daftar nomor WA (otomatis format 628...).
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={importing}
            onClick={onClose}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex-1 space-y-3 overflow-y-auto p-4">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.txt,.vcf"
            className="hidden"
            onChange={(e) => {
              void handleFileChange(e.target.files?.[0]);
              e.target.value = "";
            }}
          />

          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-medium">
              Format: <code>Nama, Nomor</code> atau <code>Nomor</code> per baris
            </label>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={() => fileRef.current?.click()}
            >
              <Upload className="h-3.5 w-3.5" />
              Pilih File (.csv/.txt/.vcf)
            </Button>
          </div>

          <Textarea
            rows={6}
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={"Budi Santoso, 081234567890, Jakarta\nSiti Aminah, 6289876543210\n085511223344"}
            className="font-mono text-xs"
          />

          {parsedRows.length > 0 && (
            <div className="rounded-lg border border-border bg-secondary/20 p-2.5">
              <p className="mb-1.5 text-[11px] font-semibold">
                Pratinjau: {parsedRows.length} kontak valid siap diimport
              </p>
              <div className="max-h-36 space-y-1 overflow-y-auto text-[11px]">
                {parsedRows.slice(0, 15).map((r, idx) => (
                  <div key={idx} className="flex items-center justify-between gap-2 border-b border-border/40 pb-1 last:border-none">
                    <span className="truncate font-medium">{r.name || "(Tanpa nama)"}</span>
                    <span className="font-mono text-muted-foreground">{r.phone}</span>
                  </div>
                ))}
                {parsedRows.length > 15 && (
                  <p className="text-center text-[10px] text-muted-foreground">
                    +{parsedRows.length - 15} kontak lainnya...
                  </p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span className="text-xs text-muted-foreground">
            {parsedRows.length} kontak terdeteksi
          </span>
          <div className="flex items-center gap-2">
            <Button type="button" size="sm" variant="outline" disabled={importing} onClick={onClose}>
              Batal
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={parsedRows.length === 0 || importing}
              onClick={() => void handleImport()}
            >
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
              Import {parsedRows.length > 0 ? `(${parsedRows.length})` : ""}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
