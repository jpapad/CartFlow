import { CommandPalette } from "./command-palette";
import { ThemeToggle } from "./theme-toggle";

export function TopBar() {
  return (
    <header className="z-30 border-b print:hidden border-line bg-background/85 backdrop-blur md:sticky md:top-0">
      <div className="mx-auto flex h-16 w-full max-w-[1600px] items-center gap-3 px-4 md:px-8">
        <CommandPalette />
        <div className="ml-auto flex items-center gap-2">
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
