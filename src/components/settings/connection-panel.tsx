"use client";

import { useState, useTransition } from "react";
import { refreshReferenceAction, testConnectionAction } from "@/app/actions/opencart";
import { Badge, Notice } from "@/components/ui";

type PingData = Extract<Awaited<ReturnType<typeof testConnectionAction>>, { ok: true }>["data"];
type RefreshData = Extract<Awaited<ReturnType<typeof refreshReferenceAction>>, { ok: true }>["data"];

export function ConnectionPanel({ disabled }: { disabled: boolean }) {
  const [pending, start] = useTransition();
  const [busy, setBusy] = useState<"ping" | "refresh" | null>(null);
  const [ping, setPing] = useState<PingData | null>(null);
  const [refreshed, setRefreshed] = useState<RefreshData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = (kind: "ping" | "refresh") =>
    start(async () => {
      setBusy(kind);
      setError(null);
      if (kind === "ping") {
        const r = await testConnectionAction();
        if (r.ok) setPing(r.data);
        else setError(`[${r.code ?? "error"}] ${r.error}`);
      } else {
        const r = await refreshReferenceAction();
        if (r.ok) setRefreshed(r.data);
        else setError(`[${r.code ?? "error"}] ${r.error}`);
      }
      setBusy(null);
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        <button className="btn" disabled={disabled || pending} onClick={() => run("ping")}>
          {busy === "ping" ? "Δοκιμή…" : "Δοκιμή σύνδεσης (ping)"}
        </button>
        <button className="btn-primary" disabled={disabled || pending} onClick={() => run("refresh")}>
          {busy === "refresh" ? "Λήψη…" : "Ανανέωση δεδομένων αναφοράς"}
        </button>
      </div>

      {error && <Notice tone="error" title="Σφάλμα">{error}</Notice>}

      {ping && (
        <Notice tone="ok" title="Η γέφυρα απάντησε">
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            <span>
              Bridge: <b>{ping.bridgeVersion}</b> ({ping.bridgeMode})
            </span>
            {ping.opencart_version && <span>OpenCart {ping.opencart_version}</span>}
            <span>PHP {ping.php}</span>
            <span>MySQL {ping.mysql}</span>
            <span>
              Prefix <code>{ping.db_prefix}</code>
            </span>
            <span>{ping.product_count.toLocaleString("el-GR")} προϊόντα</span>
            <span>
              Read-only session:{" "}
              {ping.read_only_session ? <Badge tone="ok">ναι</Badge> : <Badge tone="warn">όχι (παλιός MySQL)</Badge>}
            </span>
            <span>
              Δημιουργία νέων:{" "}
              {ping.allow_create ? (
                <Badge tone="info">ενεργή (INSERT-only, status=0)</Badge>
              ) : (
                <Badge>όχι — read-only πακέτο</Badge>
              )}
            </span>
            <span>
              Αλλαγή τιμών:{" "}
              {ping.allow_price_update ? <Badge tone="info">ενεργή (μόνο τιμή, με επιβεβαίωση)</Badge> : <Badge>όχι</Badge>}
            </span>
            {ping.allow_create && ping.image_dir_writable === false && (
              <Badge tone="error">ο φάκελος image/catalog/ δεν είναι εγγράψιμος</Badge>
            )}
          </div>
        </Notice>
      )}

      {refreshed && (
        <Notice tone="ok" title="Ενημερώθηκε το τοπικό cache">
          {Object.entries(refreshed.counts)
            .map(([k, v]) => `${k}: ${v}`)
            .join(" · ")}
          {refreshed.codesNote && <div className="mt-1 text-amber-700 dark:text-amber-300">{refreshed.codesNote}</div>}
        </Notice>
      )}
    </div>
  );
}
