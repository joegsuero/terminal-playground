import React, { ReactNode } from "react";

/**
 * The frame around a terminal: a quiet rounded surface that fills its parent.
 * No fake window chrome; the environment tabs above already say what this is.
 */
export const TerminalBase: React.FC<{ children: ReactNode; label: string }> = ({
  children,
  label,
}) => (
  <section
    aria-label={label}
    className="h-full min-h-0 flex flex-col overflow-hidden rounded-lg border bg-terminal"
  >
    {children}
  </section>
);
