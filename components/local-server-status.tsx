"use client";

import { CircleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { LANGUAGES, messages, type Language } from "@/lib/i18n";

const POLL_MS = 5000;
const TIMEOUT_MS = 3000;
const FAILURES_BEFORE_BANNER = 2;

function localPage() {
  const host = window.location.hostname;
  return host === "localhost" || host === "127.0.0.1";
}

function readLanguage(): Language {
  try {
    const stored = localStorage.getItem("fieldyield.language");
    return LANGUAGES.find((choice) => choice === stored) ?? "EN";
  } catch {
    return "EN";
  }
}

function announce(stopped: boolean) {
  document.documentElement.dataset.localServer = stopped ? "stopped" : "running";
  window.dispatchEvent(new CustomEvent("fieldyield-local-server", { detail: { stopped } }));
}

export function LocalServerStatus() {
  const [stopped, setStopped] = useState(false);
  const [lang, setLang] = useState<Language>("EN");

  useEffect(() => {
    setLang(readLanguage());
    const onLanguage = (event: Event) => {
      const next = (event as CustomEvent<Language>).detail;
      if (LANGUAGES.includes(next)) setLang(next);
    };
    window.addEventListener("fieldyield-language", onLanguage);
    return () => window.removeEventListener("fieldyield-language", onLanguage);
  }, []);

  useEffect(() => {
    if (!localPage()) return;
    let failures = 0;
    let closed = false;
    let timer = 0;

    async function check() {
      try {
        const response = await fetch("/api/local-health", {
          cache: "no-store",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        const body = await response.json() as { ok?: boolean };
        if (!response.ok || body.ok !== true) throw new Error("stopped");
        if (closed) return;
        failures = 0;
        setStopped(false);
        announce(false);
      } catch {
        if (closed) return;
        failures += 1;
        if (failures >= FAILURES_BEFORE_BANNER) {
          setStopped(true);
          announce(true);
        }
      }
    }

    function schedule() {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void check().finally(schedule);
      }, POLL_MS);
    }

    const onFocus = () => { void check(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };

    void check().finally(schedule);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!stopped) return null;
  const t = messages[lang];
  const title = t.serverStopped;
  const body = t.serverStoppedBody;
  const reload = t.reloadPage;
  return (
    <div className="local-server-banner" role="alert">
      <CircleAlert size={18} aria-hidden />
      <div className="local-server-banner-copy">
        <strong>{title}</strong>
        <p>{body}</p>
      </div>
      <button type="button" onClick={() => location.reload()}>
        {reload}
      </button>
    </div>
  );
}
