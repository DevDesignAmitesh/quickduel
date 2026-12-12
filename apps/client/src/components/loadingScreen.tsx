export const LoadingScreen = ({ label = "Loading" }: { label?: string }) => (
  <div className="fixed inset-0 flex flex-col items-center justify-center gap-4">
    <div className="h-12 w-12 animate-spin rounded-full border-4 border-white border-t-sky shadow-soft" />
    <p className="font-display text-2xl italic text-ink/80">{label}…</p>
  </div>
);
