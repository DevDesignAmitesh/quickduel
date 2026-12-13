import type { Metadata } from "next";
import { Instrument_Serif } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "@/providers/auth-provider";
import { RealtimeProvider } from "@/providers/realtime-provider";
import { StoreProvider } from "@/providers/store-provider";

const display = Instrument_Serif({ variable: "--font-instrument-serif", subsets: ["latin"], weight: "400", style: ["normal", "italic"] });

const title = "Games — stop scrolling, start playing";
const description = "Play 1v1 math duels against real people in real time, and climb the rating ladder on Games.";
const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;

// The preview image itself comes from app/opengraph-image.jpg and app/twitter-image.jpg.
export const metadata: Metadata = {
  ...(siteUrl ? { metadataBase: new URL(siteUrl) } : {}),
  title,
  description,
  openGraph: { type: "website", siteName: "Games", title, description },
  twitter: { card: "summary_large_image", title, description },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={display.variable}>
      <body>
        <StoreProvider>
          <AuthProvider>
            <RealtimeProvider>{children}</RealtimeProvider>
          </AuthProvider>
        </StoreProvider>
      </body>
    </html>
  );
}
