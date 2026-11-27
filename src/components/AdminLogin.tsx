"use client";

import { useState } from "react";
import { api } from "./api";

export function AdminLogin() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/admin/login", { password });
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="center-page">
      <form className="panel form" onSubmit={submit}>
        <h1 className="brand">
          Seg<span>Swipe</span> <small>yönetim</small>
        </h1>
        <label>
          Admin şifresi
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoFocus required />
        </label>
        <button className="btn primary" disabled={busy || !password}>
          Giriş
        </button>
        {error && <p className="error">{error}</p>}
      </form>
    </div>
  );
}
