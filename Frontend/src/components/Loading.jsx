function Loading() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex h-[100dvh] items-center justify-center bg-slate-950 text-gray-300"
    >
      <div className="flex w-64 flex-col gap-4" aria-hidden="true">
        <div className="flex items-center gap-4">
          <div className="skeleton h-16 w-16 shrink-0 rounded-full bg-slate-800"></div>
          <div className="flex flex-col gap-4">
            <div className="skeleton h-4 w-20 bg-slate-800"></div>
            <div className="skeleton h-4 w-28 bg-slate-800"></div>
          </div>
        </div>
        <div className="skeleton h-32 w-full bg-slate-800"></div>
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export default Loading;
