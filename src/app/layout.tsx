import type { Metadata } from "next";
import { Inter, Inter_Tight, JetBrains_Mono } from "next/font/google";
import { Suspense } from "react";
import { Rail, RailView } from "@/components/shell/rail";
import { THEME_SCRIPT } from "@/components/shell/theme-script";
import { TopBar } from "@/components/shell/top-bar";
import "./globals.css";

const inter = Inter({ subsets: ["latin", "greek"], variable: "--font-inter", display: "swap" });
const interTight = Inter_Tight({ subsets: ["latin", "greek"], variable: "--font-inter-tight", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin", "greek"], variable: "--font-jetbrains", display: "swap" });

export const metadata: Metadata = {
  title: "CartFlow — OpenCart Quick-Add Workbench",
  description: "Τοπικό εργαλείο ταχείας καταχώρησης προϊόντων σε OpenCart 3.0.3.6",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="el"
      data-theme="light"
      suppressHydrationWarning
      className={`h-full antialiased ${inter.variable} ${interTight.variable} ${mono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body className="min-h-full">
        <Suspense fallback={<RailView path="" />}>
          <Rail />
        </Suspense>
        <div className="md:pl-[68px] print:pl-0">
          <TopBar />
          <main className="mx-auto w-full max-w-[1600px] px-4 py-6 md:px-8 md:py-8 print:max-w-none print:p-0">{children}</main>
        </div>
      </body>
    </html>
  );
}
