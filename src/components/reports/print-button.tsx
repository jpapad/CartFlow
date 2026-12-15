"use client";

/** Opens the browser's print dialog → «Αποθήκευση ως PDF». */
export function PrintButton() {
  return (
    <button className="btn-primary" onClick={() => window.print()}>
      Αποθήκευση PDF
    </button>
  );
}
