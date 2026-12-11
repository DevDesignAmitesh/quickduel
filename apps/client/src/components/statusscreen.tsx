/** Full-screen message with actions (errors, "coming soon", "open somewhere else"…). */
export const StatusScreen = ({ title, text, children }: { title: string; text?: string; children?: React.ReactNode }) => (
  <div className="flex min-h-screen w-full items-center justify-center bg-grid px-4">
    <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-brut-lg border-[3px] border-ink bg-paper p-8 text-center shadow-brut">
      <h1 className="font-display text-3xl">{title}</h1>
      {text && <p className="text-ink/70">{text}</p>}
      {children && <div className="mt-2 flex flex-wrap justify-center gap-3">{children}</div>}
    </div>
  </div>
);
