import { parseProductsMarkdown } from "./knowledgeParser";

export interface ProductBackupPayload {
  app: "MinAI";
  type: "products_backup";
  version: 1;
  source: "main_catalog" | "crm_catalog" | "broadcast_promo_catalog";
  accountId: number;
  exportedAt: string;
  productCount: number;
  productsMarkdown: string;
}

export function downloadProductBackupJson(opts: {
  accountId: number;
  source: "main_catalog" | "crm_catalog" | "broadcast_promo_catalog";
  productsMarkdown: string;
}): number {
  const parsed = parseProductsMarkdown(opts.productsMarkdown || "");
  const payload: ProductBackupPayload = {
    app: "MinAI",
    type: "products_backup",
    version: 1,
    source: opts.source,
    accountId: opts.accountId,
    exportedAt: new Date().toISOString(),
    productCount: parsed.products.length,
    productsMarkdown: opts.productsMarkdown,
  };
  const dateStr = new Date().toISOString().slice(0, 10);
  const tag =
    opts.source === "crm_catalog"
      ? "produk-crm"
      : opts.source === "broadcast_promo_catalog"
        ? "produk-promo-broadcast"
        : "produk";
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `minai-${tag}-cs${opts.accountId}-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return parsed.products.length;
}

export async function parseProductBackupFile(file: File): Promise<{
  markdown: string;
  productCount: number;
  fileName: string;
}> {
  const rawText = await file.text();
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("File backup produk kosong");
  }

  let markdown = "";
  if (file.name.toLowerCase().endsWith(".json") || trimmed.startsWith("{")) {
    let parsedJson: Record<string, unknown>;
    try {
      parsedJson = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      throw new Error("Format file JSON backup produk tidak valid");
    }
    if (typeof parsedJson.productsMarkdown === "string") {
      markdown = parsedJson.productsMarkdown;
    } else if (
      parsedJson.knowledge &&
      typeof parsedJson.knowledge === "object" &&
      typeof (parsedJson.knowledge as Record<string, unknown>)["products.md"] === "string"
    ) {
      markdown = String((parsedJson.knowledge as Record<string, unknown>)["products.md"]);
    } else {
      throw new Error("File JSON tidak berisi data katalog produk (productsMarkdown)");
    }
  } else {
    markdown = rawText;
  }

  if (!markdown.trim()) {
    throw new Error("Konten katalog produk di dalam file kosong");
  }

  const parsed = parseProductsMarkdown(markdown);
  return {
    markdown,
    productCount: parsed.products.length,
    fileName: file.name,
  };
}
