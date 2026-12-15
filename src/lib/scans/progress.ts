import "server-only";
import { getDb } from "@/lib/db";

/** Where each catalogue stands: new codes → in the queue → ready → sent (sent items count once, as sent). */
export type ScanProgress = {
  sent: number;
  ready: number;
  inProgress: number;
  notStarted: number;
  later: number;
  exists: number;
};

export function scanProgress(): Map<string, ScanProgress> {
  const rows = getDb()
    .prepare(
      `SELECT i.scan_id,
              SUM(w.send_status = 'sent') AS sent,
              SUM(COALESCE(w.send_status, 'none') != 'sent' AND i.selected = 1 AND COALESCE(w.ready, 0) = 1) AS ready,
              SUM(COALESCE(w.send_status, 'none') != 'sent' AND i.selected = 1 AND COALESCE(w.ready, 0) = 0) AS wip,
              SUM(COALESCE(w.send_status, 'none') != 'sent' AND i.selected = 0 AND i.oc_status = 'new' AND i.decision = 'none') AS todo,
              SUM(COALESCE(w.send_status, 'none') != 'sent' AND i.selected = 0 AND i.decision != 'none') AS later,
              SUM(COALESCE(w.send_status, 'none') != 'sent' AND i.oc_status = 'exists') AS ex
       FROM scan_items i LEFT JOIN item_work w ON w.item_id = i.id
       GROUP BY i.scan_id`,
    )
    .all() as Record<string, number | string | null>[];
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return new Map(
    rows.map((r) => [
      String(r.scan_id),
      { sent: n(r.sent), ready: n(r.ready), inProgress: n(r.wip), notStarted: n(r.todo), later: n(r.later), exists: n(r.ex) },
    ]),
  );
}
