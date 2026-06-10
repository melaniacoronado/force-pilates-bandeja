"use client";

/**
 * UI temporal del importador (cleanup 2026-06-10). Sube los dos CSVs y corre la
 * carga. ⚠️ Borrar src/app/import cuando termine.
 */

import { useState } from "react";
import { importFromCsvs, type ImportResult } from "./import-actions";

export default function ImportClient() {
  const [contacts, setContacts] = useState("");
  const [memberships, setMemberships] = useState("");
  const [contactsName, setContactsName] = useState("");
  const [membershipsName, setMembershipsName] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult | null>(null);

  async function pick(
    file: File | null,
    setText: (s: string) => void,
    setName: (s: string) => void
  ) {
    if (!file) {
      setText("");
      setName("");
      return;
    }
    setName(`${file.name} (${(file.size / 1024).toFixed(0)} KB)`);
    setText(await file.text());
  }

  async function run() {
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      const r = await importFromCsvs(contacts, memberships);
      setResult(r);
    } catch (e) {
      setResult({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const canRun = (contacts || memberships) && !busy;

  return (
    <div className="max-w-xl mx-auto p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Importar desde CSV</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Herramienta temporal. Corre el upsert no-destructivo con los CSVs de
          FitTune. Asegúrate de haber corrido el cleanup primero.
        </p>
      </div>

      <div className="space-y-4">
        <label className="block">
          <span className="text-sm font-semibold text-foreground">
            CSV de contactos (Detalles de contacto)
          </span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) =>
              pick(e.target.files?.[0] ?? null, setContacts, setContactsName)
            }
            className="mt-1 block w-full text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-primary file:px-3 file:py-2 file:text-sm file:font-semibold file:text-primary-foreground hover:file:opacity-90"
          />
          {contactsName && (
            <span className="text-xs text-muted-foreground">{contactsName}</span>
          )}
        </label>

        <label className="block">
          <span className="text-sm font-semibold text-foreground">
            CSV de membresías (Membresías y packs)
          </span>
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={(e) =>
              pick(
                e.target.files?.[0] ?? null,
                setMemberships,
                setMembershipsName
              )
            }
            className="mt-1 block w-full text-sm text-muted-foreground file:mr-3 file:rounded-lg file:border-0 file:bg-primary file:px-3 file:py-2 file:text-sm file:font-semibold file:text-primary-foreground hover:file:opacity-90"
          />
          {membershipsName && (
            <span className="text-xs text-muted-foreground">
              {membershipsName}
            </span>
          )}
        </label>
      </div>

      <button
        onClick={run}
        disabled={!canRun}
        className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-bold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
      >
        {busy ? "Importando…" : "Importar"}
      </button>

      {result && (
        <div className="rounded-xl border border-border bg-card p-4 text-sm space-y-3">
          {result.error ? (
            <p className="text-destructive font-semibold">Error: {result.error}</p>
          ) : (
            <>
              {result.clients && (
                <div>
                  <p className="font-semibold text-foreground">Clientes</p>
                  <p className="text-muted-foreground">
                    {result.clients.seen} leídos · +{result.clients.inserted}{" "}
                    nuevos · {result.clients.updated} actualizados ·{" "}
                    {result.clients.skipped} sin cambio
                  </p>
                </div>
              )}
              {result.memberships && (
                <div>
                  <p className="font-semibold text-foreground">Membresías</p>
                  <p className="text-muted-foreground">
                    {result.memberships.active} activas · +
                    {result.memberships.inserted} nuevas ·{" "}
                    {result.memberships.updated} actualizadas ·{" "}
                    {result.memberships.skipped} omitidas
                  </p>
                </div>
              )}
              <p className="text-xs text-green-600 dark:text-green-400 font-medium">
                ✓ Listo. Revisa /clientes.
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
