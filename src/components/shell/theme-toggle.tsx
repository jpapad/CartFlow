"use client";

import { IconMoon, IconSun } from "@/components/icons";

export function ThemeToggle() {
  const toggle = () => {
    const el = document.documentElement;
    const next = el.getAttribute("data-theme") === "dark" ? "light" : "dark";
    el.setAttribute("data-theme", next);
    try {
      localStorage.setItem("cartflow-theme", next);
    } catch {
      /* private mode: the choice lasts until reload */
    }
  };
  return (
    <button type="button" onClick={toggle} aria-label="Εναλλαγή φωτεινού/σκούρου θέματος" title="Θέμα" className="btn size-10 px-0">
      <IconMoon className="dark:hidden" width={17} height={17} />
      <IconSun className="hidden dark:block" width={17} height={17} />
    </button>
  );
}
