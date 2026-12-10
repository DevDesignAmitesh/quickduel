import { AuthGate } from "@/components/authgate";

/** Search, game and result screens need a signed-in user (and the realtime socket). */
export default function GameLayout({ children }: { children: React.ReactNode }) {
  return <AuthGate>{children}</AuthGate>;
}
