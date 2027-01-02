/**
 * Copies text to clipboard safely across both HTTPS/localhost (`navigator.clipboard`)
 * and plain HTTP server origins (`document.execCommand("copy")` fallback).
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;

  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below when Clipboard API rejects (e.g. non-secure HTTP context or permission denied)
    }
  }

  try {
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    activeEl?.focus({ preventScroll: true });
    return ok;
  } catch {
    return false;
  }
}
