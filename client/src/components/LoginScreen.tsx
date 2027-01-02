import { useState } from "react";
import { AlertCircle, Eye, EyeOff, Globe, Loader2, Lock, User } from "lucide-react";
import { MinAiLogo } from "@/components/MinAiLogo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  getServerBaseUrl,
  isNativeApp,
  normalizeServerBaseUrl,
  resolveServerUrlForUsername,
  setServerBaseUrl,
} from "@/lib/serverConfig";
import { resetSocket } from "@/lib/socket";
import { api } from "@/services/api";

interface LoginScreenProps {
  onSuccess: (username: string | null) => void;
}

export function LoginScreen({ onSuccess }: LoginScreenProps) {
  const native = isNativeApp();
  const [serverUrl, setServerUrl] = useState(() => getServerBaseUrl());
  const [showServerInput, setShowServerInput] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUser = username.trim();
    const manualUrl = showServerInput ? normalizeServerBaseUrl(serverUrl) : "";
    const autoUrl = cleanUser ? resolveServerUrlForUsername(cleanUser) : null;

    if (native) {
      if (manualUrl) {
        setServerBaseUrl(manualUrl);
        resetSocket();
      } else if (autoUrl) {
        setServerBaseUrl(autoUrl);
        setServerUrl(autoUrl);
        resetSocket();
      } else if (!getServerBaseUrl()) {
        setShowServerInput(true);
        setError("Username belum terdaftar di mapping port otomatis. Masukkan URL Server MinAI.");
        return;
      }
    } else if (manualUrl) {
      setServerBaseUrl(manualUrl);
      resetSocket();
    }

    setSubmitting(true);
    setError(null);
    try {
      const status = await api.getAuthStatus();
      if (!status.authRequired) {
        onSuccess(status.username ?? null);
        return;
      }
      if (!cleanUser || !password) {
        setError("Masukkan username dan password.");
        return;
      }
      const res = await api.login(cleanUser, password);
      onSuccess(res.username);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Gagal terhubung ke server atau username/password salah"
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-secondary/30 p-4 text-foreground">
      <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-6 shadow-xl sm:p-7">
        <div className="flex flex-col items-center text-center">
          <MinAiLogo className="h-12 w-12 shadow-sm" />
          <h1 className="mt-3.5 text-lg font-bold tracking-tight">Masuk ke MinAI</h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Kelola chat WhatsApp, AI CS, Follow-Up, dan CRM dalam satu dashboard.
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          {error && (
            <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="minai-login-user" className="text-xs font-medium text-foreground">
              Username
            </label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="minai-login-user"
                name="username"
                type="text"
                autoComplete="username"
                autoCapitalize="none"
                autoCorrect="off"
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Masukkan username..."
                disabled={submitting}
                className="h-9 pl-10"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="minai-login-pass" className="text-xs font-medium text-foreground">
              Password
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="minai-login-pass"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan password..."
                disabled={submitting}
                className="h-9 pl-10 pr-10"
              />
              <button
                type="button"
                tabIndex={-1}
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Sembunyikan password" : "Tampilkan password"}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:text-foreground"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {showServerInput && (
            <div className="space-y-1.5">
              <label htmlFor="minai-server-url" className="text-xs font-medium text-foreground">
                URL Server Custom
              </label>
              <div className="relative">
                <Globe className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="minai-server-url"
                  name="serverUrl"
                  type="url"
                  autoCapitalize="none"
                  autoCorrect="off"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  placeholder="https://domain-anda.com atau http://192.168.1.10:3001"
                  disabled={submitting}
                  className="h-9 pl-10"
                />
              </div>
            </div>
          )}

          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Memeriksa...
              </>
            ) : (
              "Masuk ke Dashboard"
            )}
          </Button>

          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => setShowServerInput((v) => !v)}
              className="text-[11px] font-medium text-muted-foreground hover:text-foreground"
            >
              {showServerInput ? "Sembunyikan URL Server" : "Atur URL Server manual"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
