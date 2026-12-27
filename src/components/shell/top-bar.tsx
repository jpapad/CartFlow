import { Suspense } from "react";
import { CommandPalette } from "./command-palette";
import { CreditMeter } from "./credit-meter";
import { ThemeToggle } from "./theme-toggle";

export function TopBar() {
  return (
    <header className="z-30 border-b print:hidden border-line bg-background/85 backdrop-blur md:sticky md:top-0">
      <div className="mx-auto flex h-16 w-full max-w-[1600px] items-center gap-3 px-4 md:px-8">
        <CommandPalette />
        <div className="ml-auto flex items-center gap-2">
          {/* reads the URL (usePathname) → must stream in after prerendering, like the rail */}
          <Suspense fallback={null}>
            <CreditMeter />
          </Suspense>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
