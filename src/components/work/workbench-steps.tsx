"use client";

import { useState, type ReactNode } from "react";
import { IconArrowLeft, IconArrowRight, IconCheck, IconImage, IconSearch, IconSend, IconSparkle } from "@/components/icons";

type Step = { key: string; title: string; hint: string; done: boolean; content: ReactNode };

const ICONS = [IconSearch, IconImage, IconSparkle, IconSend];

/**
 * Shows one step of the per-product workflow at a time. All panels stay mounted (only hidden),
 * so unsaved edits are not lost when switching steps.
 */
export function WorkbenchSteps({ itemId, steps, initial }: { itemId: number; steps: Step[]; initial: number }) {
  // Starts at the first unfinished step (computed on the server). The key resets it per product.
  const [state, setState] = useState({ itemId, active: initial });
  const active = state.itemId === itemId ? state.active : initial;

  const go = (i: number) => {
    setState({ itemId, active: i });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <div className="space-y-5">
      <ol className="card grid grid-cols-2 gap-2 p-2 sm:grid-cols-4">
        {steps.map((s, i) => {
          const Icon = ICONS[i] ?? IconCheck;
          const on = i === active;
          return (
            <li key={s.key}>
              <button
                onClick={() => go(i)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                  on ? "bg-primary-soft ring-1 ring-indigo-500/30" : "hover:bg-surface-2"
                }`}
              >
                <span
                  className={`grid size-8 shrink-0 place-items-center rounded-full text-sm font-semibold ${
                    s.done ? "bg-emerald-500 text-white" : on ? "bg-primary text-white" : "bg-black/[0.06] dark:bg-white/[0.08]"
                  }`}
                >
                  {s.done ? <IconCheck width={16} height={16} strokeWidth={2.6} /> : <Icon width={16} height={16} />}
                </span>
                <span className="min-w-0">
                  <span className="muted block text-[11px] font-medium">Βήμα {i + 1}</span>
                  <span className={`block truncate text-sm font-medium ${on ? "text-primary" : ""}`}>{s.title}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ol>

      {steps.map((s, i) => (
        <div key={s.key} className={i === active ? "space-y-4" : "hidden"}>
          <p className="muted px-1 text-sm">{s.hint}</p>
          {s.content}
          <div className="flex items-center gap-2 pt-1">
            {i > 0 && (
              <button className="btn" onClick={() => go(i - 1)}>
                <IconArrowLeft width={16} height={16} /> {steps[i - 1].title}
              </button>
            )}
            {i < steps.length - 1 && (
              <button className="btn-primary ml-auto" onClick={() => go(i + 1)}>
                {steps[i + 1].title} <IconArrowRight width={16} height={16} />
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
