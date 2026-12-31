"use client";

import { useEffect, useSyncExternalStore } from "react";

const APP_NAME = "FieldYield";
const POLL_MS = 5000;
const TIMEOUT_MS = 3000;
const FAIL_LIMIT = 2;

type Locale = "en" | "es" | "pt";

const TEXT: Record<Locale, { title: string; body: string; reload: string }> = {
  en: {
    title: `${APP_NAME} stopped running`,
    body: `The terminal window that runs ${APP_NAME} was closed, so this page can no longer process files. Open the ${APP_NAME} folder and run \`bash start.sh\` (macOS) or \`Start.cmd\` (Windows), then reload this page.`,
    reload: "Reload page",
  },
  es: {
    title: `${APP_NAME} dejó de ejecutarse`,
    body: `Se cerró la ventana de terminal que ejecuta ${APP_NAME}, así que esta página ya no puede procesar archivos. Abre la carpeta de ${APP_NAME} y ejecuta \`bash start.sh\` (macOS) o \`Start.cmd\` (Windows), luego vuelve a cargar esta página.`,
    reload: "Recargar página",
  },
  pt: {
    title: `${APP_NAME} parou de executar`,
    body: `A janela do terminal que executa o ${APP_NAME} foi fechada, então esta página não pode mais processar arquivos. Abra a pasta do ${APP_NAME} e execute \`bash start.sh\` (macOS) ou \`Start.cmd\` (Windows), depois recarregue esta página.`,
    reload: "Recarregar página",
  },
};

let stopped = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function setStopped(next: boolean) {
  if (stopped === next) return;
  stopped = next;
  if (typeof document !== "undefined") {
    document.documentElement.dataset.localServer = next ? "stopped" : "ok";
  }
  emit();
}

export function subscribeLocalServer(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function subscribe(listener: () => void) {
  return subscribeLocalServer(listener);
}

export function useLocalServerStopped() {
  return useSyncExternalStore(subscribe, () => stopped, () => false);
}

export function getLocalServerStopped() {
  return stopped;
}

export function isLocalRuntime() {
  return typeof window !== "undefined" && isLocalPage();
}

function isLocalPage() {
  return ["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname);
}

function pageLocale(): Locale {
  const lang = (document.documentElement.lang || navigator.language || "en").toLowerCase();
  if (lang.startsWith("es")) return "es";
  if (lang.startsWith("pt")) return "pt";
  return "en";
}

async function checkHealth() {
  try {
    const response = await fetch("/api/local-health", {
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return false;
    const data = await response.json() as { ok?: boolean };
    return data.ok === true;
  } catch {
    return false;
  }
}

export function LocalServerStatus() {
  const halted = useLocalServerStopped();
  const locale = useSyncExternalStore(
    (listener) => {
      const observer = new MutationObserver(listener);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
      return () => observer.disconnect();
    },
    pageLocale,
    () => "en" as Locale,
  );

  useEffect(() => {
    if (!isLocalPage()) return;
    let failures = 0;
    let cancelled = false;
    let timer = 0;

    const run = async () => {
      const ok = await checkHealth();
      if (cancelled) return;
      if (ok) {
        failures = 0;
        setStopped(false);
      } else {
        failures += 1;
        if (failures >= FAIL_LIMIT) setStopped(true);
      }
    };

    const onFocus = () => { void run(); };
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };

    void run();
    timer = window.setInterval(() => { void run(); }, POLL_MS);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (!halted) return null;
  const text = TEXT[locale];
  return (
    <div className="local-server-banner banner" role="alert">
      <svg className="local-server-banner-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="10" />
        <line x1="12" y1="8" x2="12" y2="12" />
        <line x1="12" y1="16" x2="12.01" y2="16" />
      </svg>
      <div className="local-server-banner-copy">
        <strong>{text.title}</strong>
        <p>{text.body}</p>
      </div>
      <button type="button" className="local-server-banner-reload" onClick={() => location.reload()}>
        {text.reload}
      </button>
    </div>
  );
}
