"use client";

import { Search } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { interpretQuery } from "@/lib/geo";
import { messages, type Language } from "@/lib/i18n";
import { notice } from "@/lib/notices";
import type { PlaceSuggestion } from "@/lib/photon";

const unavailable = "Place search is unavailable. Enter latitude and longitude instead.";

type Props = {
  lang: Language;
  children?: React.ReactNode;
  onPlace: (lng: number, lat: number) => void;
  disabled?: boolean;
  stoppedLabel?: string;
};

export function PlaceSearch({ lang, onPlace, children, disabled = false, stoppedLabel = "Stopped" }: Props) {
  const t = messages[lang];
  const listId = useId();
  const submitPending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<PlaceSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const reading = interpretQuery(query);
  const text = query.trim();

  function reset(show: boolean) {
    submitPending.current = false;
    setOpen(show);
    setPlaces([]);
    setActive(0);
    setBusy(false);
    setMessage("");
  }

  useEffect(() => {
    if (disabled || !open || reading.type !== "text" || text.length < 2) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      setBusy(true);
      try {
        const params = new URLSearchParams({ q: text, lang: lang.toLowerCase() });
        const response = await fetch("/api/geocode?" + params, { signal });
        const body: { places?: PlaceSuggestion[]; error?: string } = await response.json();
        if (signal.aborted) return;
        if (!response.ok) {
          setMessage(body.error || unavailable);
        } else if (!body.places?.length) {
          setMessage("No matching places.");
        } else if (submitPending.current) {
          choose(body.places[0]);
        } else {
          setPlaces(body.places);
        }
      } catch {
        if (!signal.aborted) setMessage(unavailable);
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [disabled, open, reading.type, text, lang, retry]);

  const options = reading.type === "coordinates"
    ? [{ id: "coords", label: t.goToCoordinates, detail: text, lng: reading.lng, lat: reading.lat }]
    : places;
  const status = reading.type === "invalid-coordinates" ? reading.message : message;
  const expanded = open && options.length > 0;
  const optionId = (i: number) => listId + "-" + i;
  const label = (place: PlaceSuggestion) => place.label === "Unnamed place" ? t.unnamed : place.label;

  function choose(place: PlaceSuggestion) {
    reset(false);
    if (reading.type === "text") setQuery(label(place));
    onPlace(place.lng, place.lat);
    input.current?.blur();
  }

  return (
    <div className="place-search" onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) reset(false);
    }}>
      <div className="search-pill glass">
        <Search size={16} className={busy ? "shrink-0 animate-pulse text-blue" : "shrink-0 text-muted"} aria-hidden />
        <input
          ref={input} role="combobox" aria-label={t.search} aria-autocomplete="list"
          aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
          aria-activedescendant={expanded ? optionId(active) : undefined}
          placeholder={t.search} autoComplete="off" spellCheck={false} maxLength={120} disabled={disabled}
          value={query}
          onFocus={() => { if (text) setOpen(true); }}
          onChange={event => {
            const next = event.target.value;
            if (next.trim() !== text || !open) reset(!!next.trim());
            setQuery(next);
          }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              reset(false);
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (expanded) choose(options[active]);
              else if (reading.type === "coordinates") choose(options[0]);
              else if (reading.type === "text" && text.length >= 2) {
                submitPending.current = true;
                if (message) {
                  setMessage("");
                  setRetry(value => value + 1);
                }
                setOpen(true);
              }
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (!expanded) {
                if (text) setOpen(true);
                return;
              }
              const next = Math.max(0, Math.min(options.length - 1, active + (event.key === "ArrowDown" ? 1 : -1)));
              setActive(next);
              document.getElementById(optionId(next))?.scrollIntoView?.({ block: "nearest" });
            }
          }}
        />
        {disabled && busy ? <span role="status">{stoppedLabel}</span> : busy ? <span role="status" className="sr-only">{t.searching}</span> : null}
        {children}
      </div>
      {expanded && (
        <ul id={listId} role="listbox" aria-label={t.search} className="places glass">
          {options.map((place, i) => (
            <li key={place.id + "-" + i} role="option" id={optionId(i)} aria-selected={i === active}
              onMouseEnter={() => setActive(i)} onMouseDown={e => e.preventDefault()} onClick={() => choose(place)}>
              <strong>{label(place)}</strong>
              <span>{place.detail === "Place" ? t.place : place.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {open && status && <div role="status" className="places glass search-status">{notice(status, lang)}</div>}
    </div>
  );
}
