"use client";

import { useEffect, useRef, useState, type Ref } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatDate, formatMonth } from "@/lib/dates";
import { cn } from "@/lib/utils";

const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const iso = (date: Date) => date.toISOString().slice(0, 10);
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const localToday = () => {
  const now = new Date();
  return iso(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
};
const addDays = (day: string, count: number) => iso(new Date(utc(day).getTime() + count * 86_400_000));
/** The same day in another month, or that month's last day when it is shorter. */
const addMonths = (day: string, count: number) => {
  const date = utc(day), year = date.getUTCFullYear(), month = date.getUTCMonth() + count;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), last))));
};
const weekday = (day: string) => (utc(day).getUTCDay() + 6) % 7;

/** A day field that reads like every other date. The value is YYYY-MM-DD, or empty when the date is optional. */
export function DateField({ id, value, onChange, label, min, max, required, disabled, ref }: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label: string;
  min?: string;
  max?: string;
  /** Leaves out "Clear date". */
  required?: boolean;
  disabled?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  const [open, setOpen] = useState(false);
  // The day the keyboard is on. It also decides which month shows.
  const [current, setCurrent] = useState(value || localToday());
  const grid = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${current}"]`)?.focus();
  }, [current]);

  const within = (day: string) => min && day < min ? min : max && day > max ? max : day;
  const move = (day: string) => {
    const next = within(day);
    if (next === current) return;
    moved.current = true;
    setCurrent(next);
  };
  const pick = (day: string) => { onChange(day); setOpen(false); };
  const today = localToday();
  const start = `${current.slice(0, 8)}01`;
  const days = Array.from({ length: utc(addDays(addMonths(start, 1), -1)).getUTCDate() }, (_, index) => addDays(start, index));
  const display = value ? formatDate(value) : "Choose a date";
  const steps = [
    { name: "Previous year", months: -12, Icon: ChevronsLeft },
    { name: "Previous month", months: -1, Icon: ChevronLeft },
    { name: "Next month", months: 1, Icon: ChevronRight },
    { name: "Next year", months: 12, Icon: ChevronsRight },
  ].map(({ name, months, Icon }) => (
    <Button key={name} type="button" variant="ghost" size="icon-sm" aria-label={name} className="text-muted-foreground" onClick={() => setCurrent(within(addMonths(current, months)))}><Icon aria-hidden="true" /></Button>
  ));

  return (
    <Popover open={open} onOpenChange={(next) => { if (next) setCurrent(within(value || today)); setOpen(next); }}>
      <PopoverTrigger asChild>
        <Button ref={ref} id={id} type="button" variant="outline" data-variant={undefined} data-action={undefined} disabled={disabled} aria-label={`${label}: ${display}`} className={cn("w-full justify-between border bg-card px-3 font-normal tabular-nums hover:bg-secondary active:bg-accent", !value && "text-muted-foreground")}>
          {display}
          <CalendarDays aria-hidden="true" className="text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        aria-label={label}
        onOpenAutoFocus={(event) => { event.preventDefault(); grid.current?.querySelector<HTMLElement>("[tabindex='0']")?.focus(); }}
        className="max-h-(--radix-popover-content-available-height) w-[min(19rem,calc(100vw-1.5rem))] overflow-y-auto p-3"
      >
        <div className="mb-2 flex items-center justify-between text-sm font-semibold">
          <span className="flex">{steps.slice(0, 2)}</span>
          <span aria-live="polite">{formatMonth(start)}</span>
          <span className="flex">{steps.slice(2)}</span>
        </div>
        <div
          ref={grid}
          className="grid grid-cols-7 gap-0.5"
          role="group"
          aria-label={`${label} calendar`}
          onKeyDown={(event) => {
            const to = {
              ArrowLeft: () => addDays(current, -1), ArrowRight: () => addDays(current, 1),
              ArrowUp: () => addDays(current, -7), ArrowDown: () => addDays(current, 7),
              Home: () => addDays(current, -weekday(current)), End: () => addDays(current, 6 - weekday(current)),
              PageUp: () => addMonths(current, event.shiftKey ? -12 : -1), PageDown: () => addMonths(current, event.shiftKey ? 12 : 1),
            }[event.key];
            if (to) { event.preventDefault(); move(to()); }
          }}
        >
          {WEEKDAYS.map((day) => <span key={day} aria-hidden="true" className="py-1 text-center text-[11px] font-medium text-muted-foreground">{day}</span>)}
          {days.map((day, index) => {
            const selected = day === value;
            return (
              <button
                key={day}
                type="button"
                data-day={day}
                tabIndex={day === current ? 0 : -1}
                disabled={day !== within(day)}
                aria-pressed={selected}
                aria-current={day === today ? "date" : undefined}
                aria-label={formatDate(day)}
                style={index ? undefined : { gridColumnStart: weekday(day) + 1 }}
                onClick={() => pick(day)}
                className={cn("h-8 rounded-md text-[13px] tabular-nums transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 max-md:h-11", day === today && "ring-1 ring-inset ring-border", selected && "bg-primary font-medium text-primary-foreground hover:bg-primary")}
              >
                {Number(day.slice(8))}
              </button>
            );
          })}
        </div>
        {value && !required && <Button type="button" variant="ghost" size="sm" className="mt-2 w-full text-muted-foreground" onClick={() => pick("")}>Clear date</Button>}
      </PopoverContent>
    </Popover>
  );
}
