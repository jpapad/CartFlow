"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconFile, IconInbox, IconLogo, IconPlug, IconQueue, IconReport, IconStar, IconTruck } from "@/components/icons";

const MAIN = [
  { href: "/", label: "Σήμερα", short: "Σήμερα", icon: IconInbox, exact: true },
  { href: "/scans", label: "Κατάλογοι PDF", short: "Κατάλογοι", icon: IconFile },
  { href: "/work", label: "Ουρά εργασίας", short: "Ουρά", icon: IconQueue },
  { href: "/reports", label: "Αναφορές", short: "Αναφορές", icon: IconReport },
];
const SETUP = [
  { href: "/suppliers", label: "Προμηθευτές", short: "Προμηθ.", icon: IconTruck },
  { href: "/manufacturers", label: "Κατασκευαστές", short: "Κατασκ.", icon: IconStar },
  { href: "/settings", label: "Σύνδεση OpenCart", short: "Σύνδεση", icon: IconPlug },
];

export function Rail() {
  return <RailView path={usePathname()} />;
}

/** Slim icon navigation: left column on desktop, top row on phones. Also the static Suspense fallback (path=""). */
export function RailView({ path }: { path: string }) {
  const active = (href: string, exact?: boolean) => (exact ? path === href : path === href || path.startsWith(href + "/"));
  const item = (n: (typeof MAIN)[number] & { exact?: boolean }) => {
    const on = active(n.href, n.exact);
    return (
      <Link
        key={n.href}
        href={n.href}
        aria-label={n.label}
        title={n.label}
        aria-current={on ? "page" : undefined}
        className={`group relative flex h-11 shrink-0 flex-col items-center justify-center gap-0.5 rounded-xl px-2 transition md:h-auto md:w-[60px] md:py-1.5 ${
          on ? "bg-primary-soft text-primary-text" : "muted hover:bg-black/5 hover:text-foreground dark:hover:bg-white/5"
        }`}
      >
        <n.icon width={20} height={20} strokeWidth={2} />
        <span className={`hidden text-[10px] leading-tight md:block ${on ? "font-semibold" : ""}`}>{n.short}</span>
      </Link>
    );
  };
  return (
    <nav
      aria-label="Κύριο μενού"
      className="sticky top-0 z-40 flex print:hidden items-center gap-1 overflow-x-auto border-b border-line px-3 py-2 md:fixed md:inset-y-0 md:left-0 md:w-[68px] md:flex-col md:overflow-visible md:border-r md:border-b-0 md:px-0 md:py-4"
      style={{ background: "var(--rail)" }}
    >
      <Link href="/" aria-label="CartFlow — Σήμερα" className="mr-2 grid size-9 shrink-0 place-items-center rounded-[11px] bg-primary text-white md:mr-0 md:mb-3">
        <IconLogo width={18} height={18} strokeWidth={2.4} />
      </Link>
      {MAIN.map(item)}
      <div className="mx-1 h-6 w-px bg-line md:mx-0 md:my-2 md:h-px md:w-7" />
      {SETUP.map(item)}
    </nav>
  );
}
