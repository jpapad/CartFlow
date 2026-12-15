"use client";

import { useEffect, useRef, useState } from "react";
import { UploadForm } from "./upload-form";

type SupplierOption = { id: string; name: string; hasPattern: boolean };

const OPEN_EVENT = "cartflow:new-scan";

/** Button that opens the «Νέος κατάλογος» popup (rendered by <ScanDropzone> on the same page). */
export function NewScanButton({ className = "btn-primary", children = "+ Νέος κατάλογος" }: { className?: string; children?: React.ReactNode }) {
  return (
    <button type="button" className={className} onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))}>
      {children}
    </button>
  );
}

/** «Νέος κατάλογος» popup: opened by <NewScanButton>, or by dropping a PDF anywhere on the page (file preset). */
export function ScanDropzone({ suppliers }: { suppliers: SupplierOption[] }) {
  const [dragging, setDragging] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [open, setOpen] = useState(false);
  const depth = useRef(0);
  const close = () => {
    setOpen(false);
    setFile(null);
  };

  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setFile(null);
      }
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [open]);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      const f = e.dataTransfer?.files?.[0];
      if (f && (f.type === "application/pdf" || /\.pdf$/i.test(f.name))) {
        setFile(f);
        setOpen(true);
      }
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, []);

  if (suppliers.length === 0) return null;
  return (
    <>
      {dragging && !open && (
        <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-primary/10 backdrop-blur-[2px]">
          <div className="rounded-2xl border-2 border-dashed border-primary bg-surface px-10 py-8 text-center shadow-xl">
            <div className="text-lg font-semibold">Άφησε το PDF εδώ</div>
            <div className="muted mt-1 text-sm">για νέο κατάλογο</div>
          </div>
        </div>
      )}
      {open && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Νέος κατάλογος"
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <div className="w-full max-w-xl rounded-2xl bg-surface p-5 shadow-2xl">
            <div className="mb-4 flex items-center">
              <h2 className="text-lg font-semibold">Νέος κατάλογος</h2>
              <button className="btn ml-auto h-8" onClick={close} aria-label="Κλείσιμο">
                ✕
              </button>
            </div>
            <UploadForm key={file ? file.name + file.size : "empty"} suppliers={suppliers} initialFile={file} bare />
          </div>
        </div>
      )}
    </>
  );
}
