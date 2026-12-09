"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconFile, IconInbox, IconLogo, IconPlug, IconQueue, IconStar, IconTruck } from "@/components/icons";

const MAIN = [
  { href: "/", label: "Σήμερα", icon: IconInbox, exact: true },
  { href: "/scans", label: "Κατάλογοι PDF", icon: IconFile },
  { href: "/work", label: "Ουρά εργασίας", icon: IconQueue },
];
const SETUP = [
  { href: "/suppliers", label: "Προμηθευτές", icon: IconTruck },
  { href: "/manufacturers", label: "Κατασκευαστές", icon: IconStar },
  { href: "/settings", label: "Σύνδεση OpenCart", icon: IconPlug },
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
        className={`group relative grid size-11 shrink-0 place-items-center rounded-xl transition ${
          on ? "bg-primary-soft text-primary-text" : "muted hover:bg-black/5 dark:hover:bg-white/5"
        }`}
      >
        <n.icon width={20} height={20} strokeWidth={2} />
        <span className="pointer-events-none absolute left-full z-50 ml-2 hidden rounded-lg bg-foreground px-2 py-1 text-xs font-medium whitespace-nowrap text-background opacity-0 transition group-hover:opacity-100 md:block">
          {n.label}
        </span>
      </Link>
    );
  };
  return (
    <nav
      aria-label="Κύριο μενού"
      className="sticky top-0 z-40 flex items-center gap-1 overflow-x-auto border-b border-line px-3 py-2 md:fixed md:inset-y-0 md:left-0 md:w-[68px] md:flex-col md:overflow-visible md:border-r md:border-b-0 md:px-0 md:py-4"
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
