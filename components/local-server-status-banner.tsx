"use client";
type Props = { title: string; body: string; reloadLabel: string };
export function LocalServerStoppedBanner({ title, body, reloadLabel }: Props) {
  return (
    <div role="alert" aria-live="assertive" style={{
      position: "fixed", top: 0, left: 0, right: 0, zIndex: 2147483000,
      display: "flex", alignItems: "center", gap: 12,
      padding: "10px 16px", background: "#FEF2F2", borderBottom: "1px solid #FCA5A5",
      color: "#991B1B", fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
      fontSize: 13, lineHeight: 1.4, boxShadow: "0 1px 3px rgba(0,0,0,0.08)" }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#DC2626" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flex: "0 0 auto" }}>
        <circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <div style={{ flex: "1 1 auto", minWidth: 0, textAlign: "left" }}>
        <div style={{ fontWeight: 600, fontSize: 14 }}>{title}</div>
        <div>{body}</div>
      </div>
      <button type="button" onClick={() => location.reload()} style={{
        flex: "0 0 auto", padding: "6px 14px", borderRadius: 6, border: "none",
        background: "#DC2626", color: "#FFFFFF", fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
        {reloadLabel}
      </button>
    </div>
  );
}
