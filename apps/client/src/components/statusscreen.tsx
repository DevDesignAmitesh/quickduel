/** Full-screen message with actions (errors, "coming soon", "open somewhere else"…). */
export const StatusScreen = ({ title, text, children }: { title: string; text?: string; children?: React.ReactNode }) => (
  <div className="flex min-h-screen w-full items-center justify-center px-4">
    <div className="glass flex w-full max-w-md flex-col items-center gap-4 rounded-3xl p-8 text-center">
      <h1 className="font-display text-5xl leading-none">{title}</h1>
      {text && <p className="text-ink/65">{text}</p>}
      {children && <div className="mt-2 flex flex-wrap justify-center gap-3">{children}</div>}
    </div>
  </div>
);
