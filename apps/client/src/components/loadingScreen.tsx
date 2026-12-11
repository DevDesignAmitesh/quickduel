export const LoadingScreen = ({ label = "Loading" }: { label?: string }) => (
  <div className="fixed inset-0 flex flex-col items-center justify-center gap-4 bg-cream bg-grid">
    <div className="h-12 w-12 animate-spin rounded-full border-[3px] border-ink border-t-brand-yellow" />
    <p className="font-mono text-sm font-bold uppercase tracking-widest">{label}</p>
  </div>
);
