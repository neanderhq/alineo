"use client";

import { useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const iso = (date: Date) => date.toISOString().slice(0, 10);
const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const monthStart = (value: string) => {
  const base = valid(value) ? new Date(`${value}T00:00:00Z`) : new Date();
  return new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
};

/** A YYYY-MM-DD text field joined to a calendar dropdown. The field keeps its id, so labels and tests still find it. */
export function DateField({ id, value, onChange, disabled, label }: { id: string; value: string; onChange: (value: string) => void; disabled?: boolean; label: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState(() => monthStart(value));
  const year = view.getUTCFullYear(), month = view.getUTCMonth();
  const offset = (view.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const today = iso(new Date());
  const step = (delta: number) => setView(new Date(Date.UTC(year, month + delta, 1)));
  return (
    <div className="flex">
      <Input id={id} value={value} placeholder="YYYY-MM-DD" inputMode="numeric" disabled={disabled} onChange={(event) => onChange(event.target.value)} className="rounded-r-none tabular-nums" />
      <Popover open={open} onOpenChange={(next) => { setOpen(next); if (next) setView(monthStart(value)); }}>
        <PopoverTrigger asChild>
          <button type="button" disabled={disabled} aria-label={`Choose ${label.toLowerCase()}`} className="grid w-9 shrink-0 place-items-center rounded-r-md border border-l-0 border-input bg-background text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50">
            <CalendarDays className="size-4" aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-72 p-3">
          <div className="mb-2 flex items-center justify-between text-sm font-semibold">
            <button type="button" aria-label="Previous month" onClick={() => step(-1)} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><ChevronLeft className="size-4" /></button>
            <span aria-live="polite">{view.toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" })}</span>
            <button type="button" aria-label="Next month" onClick={() => step(1)} className="grid size-7 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><ChevronRight className="size-4" /></button>
          </div>
          <div className="grid grid-cols-7 gap-0.5" role="group" aria-label={`${label} calendar`}>
            {WEEKDAYS.map((day) => <span key={day} aria-hidden="true" className="py-1 text-center text-[11px] font-medium text-muted-foreground">{day}</span>)}
            {Array.from({ length: offset }, (_, index) => <span key={`blank-${index}`} />)}
            {Array.from({ length: days }, (_, index) => {
              const date = iso(new Date(Date.UTC(year, month, index + 1)));
              const selected = date === value;
              return (
                <button
                  key={date}
                  type="button"
                  aria-pressed={selected}
                  aria-label={new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: "long", timeZone: "UTC" })}
                  onClick={() => { onChange(date); setOpen(false); }}
                  className={cn("h-8 rounded-md text-[13px] tabular-nums transition-colors hover:bg-muted", date === today && "ring-1 ring-inset ring-border", selected && "bg-primary font-medium text-primary-foreground hover:bg-primary")}
                >
                  {index + 1}
                </button>
              );
            })}
          </div>
          {value && <button type="button" onClick={() => { onChange(""); setOpen(false); }} className="mt-2 w-full rounded-md py-1.5 text-sm text-muted-foreground hover:bg-muted hover:text-foreground">Clear date</button>}
        </PopoverContent>
      </Popover>
    </div>
  );
}
