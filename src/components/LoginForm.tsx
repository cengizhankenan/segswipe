"use client";

import { useEffect, useState } from "react";
import { api } from "./api";

export function LoginForm() {
  const [step, setStep] = useState<"password" | "name">("password");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [names, setNames] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setName(localStorage.getItem("segswipe.name") ?? "");
  }, []);

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ names: string[] }>("/api/login", { password });
      setNames(r.names);
      setStep("name");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitName(chosen: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ name: string }>("/api/login", { password, name: chosen });
      localStorage.setItem("segswipe.name", r.name);
      window.location.href = "/";
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <div className="panel">
        <h1 className="brand">
          Seg<span>Swipe</span>
        </h1>
        <p className="muted">Segmentasyon örneklerini kaydırarak ayıkla: sola kötü, sağa iyi.</p>

        {step === "password" ? (
          <form onSubmit={submitPassword} className="form">
            <label>
              Ekip şifresi
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoFocus
                required
              />
            </label>
            <button className="btn primary" disabled={busy || !password}>
              Devam
            </button>
          </form>
        ) : (
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              submitName(name);
            }}
          >
            {names.length > 0 && (
              <div className="name-list">
                <span className="muted small">Daha önce giriş yapanlar</span>
                <div className="name-chips">
                  {names.map((n) => (
                    <button type="button" key={n} className="chip-btn" disabled={busy} onClick={() => submitName(n)}>
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <label>
              {names.length > 0 ? "…ya da ismini yaz" : "İsmin"}
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={40}
                placeholder="ör. Ayşe"
                autoFocus
                required
              />
            </label>
            <button className="btn primary" disabled={busy || !name.trim()}>
              Başla
            </button>
            <p className="muted small">Aynı ismi her cihazda aynı yaz; oyların bu isimle sayılır.</p>
          </form>
        )}
        {error && <p className="error">{error}</p>}
      </div>
    </div>
  );
}
