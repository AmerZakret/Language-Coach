import { createContext, useContext, useId, useRef } from "react";
import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { cn } from "../../design/classes";
import { luganiMotion, settled, useLuganiMotion } from "../../design/motion";

// Lugani Tabs: the shadcn/ui Tabs API (Tabs, TabsList, TabsTrigger,
// TabsContent) on the WAI-ARIA tabs pattern with automatic activation.
type TabsState = { value: string; select: (value: string) => void; id: string };
const TabsContext = createContext<TabsState | null>(null);
const useTabs = () => {
  const state = useContext(TabsContext);
  if (!state) throw new Error("Tabs parts must be used inside <Tabs>");
  return state;
};
const slug = (value: string) => value.replace(/[^a-z0-9_-]/gi, "-");

export function Tabs({ value, onValueChange, className, children }:
  { value: string; onValueChange: (value: string) => void; className?: string; children: ReactNode }) {
  const id = useId();
  return <TabsContext.Provider value={{ value, select: onValueChange, id }}>
    <div data-slot="tabs" className={className}><LayoutGroup id={id}>{children}</LayoutGroup></div>
  </TabsContext.Provider>;
}

export function TabsList({ className, children, ...props }: ComponentProps<"div">) {
  const list = useRef<HTMLDivElement>(null);
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const tabs = [...(list.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])') ?? [])];
    const index = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const rtl = getComputedStyle(list.current!).direction === "rtl";
    const step = { ArrowRight: rtl ? -1 : 1, ArrowLeft: rtl ? 1 : -1 }[event.key];
    const target = step !== undefined ? tabs[(index + step + tabs.length) % tabs.length]
      : event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : undefined;
    if (!target) return;
    event.preventDefault();
    target.focus();
    target.click();
  }
  return <div {...props} ref={list} role="tablist" data-slot="tabs-list" className={cn("lugani-tabs-list", className)}
    onKeyDown={move}>{children}</div>;
}

export function TabsTrigger({ value, className, children, onClick, ...props }:
  Omit<ComponentProps<"button">, "value"> & { value: string }) {
  const tabs = useTabs();
  const reduced = useLuganiMotion();
  const selected = tabs.value === value;
  return <button {...props} type="button" role="tab" data-slot="tabs-trigger"
    id={`${tabs.id}-tab-${slug(value)}`} aria-controls={`${tabs.id}-panel-${slug(value)}`}
    aria-selected={selected} tabIndex={selected ? 0 : -1} data-state={selected ? "active" : "inactive"}
    className={cn("lugani-tabs-trigger", className)}
    onClick={event => { onClick?.(event); if (!event.defaultPrevented) tabs.select(value); }}>
    {selected && <motion.span aria-hidden="true" className="lugani-tabs-indicator"
      layoutId={reduced ? undefined : "tabs-indicator"} transition={reduced ? settled : luganiMotion.component} />}
    <span className="lugani-tabs-label">{children}</span>
  </button>;
}

export function TabsContent({ value, className, children }: { value: string; className?: string; children: ReactNode }) {
  const tabs = useTabs();
  const reduced = useLuganiMotion();
  return <AnimatePresence mode="wait" initial={false}>
    {tabs.value === value && <motion.div key={value} role="tabpanel" data-slot="tabs-content"
      id={`${tabs.id}-panel-${slug(value)}`} aria-labelledby={`${tabs.id}-tab-${slug(value)}`}
      tabIndex={0} className={cn("lugani-tabs-content", className)}
      initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}
      exit={reduced ? undefined : { opacity: 0, y: -4 }}
      transition={reduced ? settled : luganiMotion.page}>{children}</motion.div>}
  </AnimatePresence>;
}
