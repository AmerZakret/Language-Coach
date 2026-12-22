import type { ReactNode } from "react";

type Tone = "warning" | "info";

/**
 * One visual family for sync, recovery and maintenance notices: a tinted
 * semantic surface, an icon, concise copy and inline actions. `alert` is used
 * only when work is paused; everything else is a polite status.
 */
export function SystemNotice({ tone = "warning", urgent = false, children, actions }:
  { tone?: Tone; urgent?: boolean; children: ReactNode; actions?: ReactNode }) {
  return <aside role={urgent ? "alert" : "status"} className={`system-notice system-notice-${tone}`}>
    <svg className="system-notice-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9.25" fill="none" stroke="currentColor" strokeWidth="2" />
      {tone === "warning"
        ? <><path d="M12 7.5v5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /><circle cx="12" cy="16.6" r="1.25" fill="currentColor" /></>
        : <><path d="M12 11v5.5" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" /><circle cx="12" cy="7.6" r="1.25" fill="currentColor" /></>}
    </svg>
    <div className="system-notice-body">
      <div className="system-notice-text">{children}</div>
      {actions && <div className="system-notice-actions">{actions}</div>}
    </div>
  </aside>;
}
