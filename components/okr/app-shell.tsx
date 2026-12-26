"use client";

import Image from "next/image";
import { Fragment, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  History,
  Home,
  LogOut,
  ListChecks,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Sun,
  Target,
  TrendingUp,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { avatarColor, initials } from "@/lib/avatar";
import { NotificationBell } from "@/components/okr/notification-bell";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { PageEnter, SlideMark } from "@/components/motion/motion";
import { PageLoading } from "@/components/okr/page-loading";
import { cn } from "@/lib/utils";
import type { Workspace } from "@/app/types";
import { WorkspaceSwitcher } from "@/components/okr/workspace-switcher";

interface NavItem {
  id: string;
  href: string;
  label: string;
  icon: LucideIcon;
  managersOnly?: boolean;
}

const navItems: NavItem[] = [
  { id: "home", href: "/dashboard", label: "Home", icon: Home },
  { id: "goals", href: "/dashboard/goals", label: "Goals", icon: Target },
  { id: "check-in-queue", href: "/dashboard/check-in-queue", label: "Check-in queue", icon: ListChecks, managersOnly: true },
  { id: "cycles", href: "/dashboard/cycles", label: "Cycles", icon: CalendarRange },
  { id: "reports", href: "/dashboard/reports", label: "Reports", icon: BarChart3 },
  { id: "insights", href: "/dashboard/insights", label: "Insights", icon: TrendingUp },
  { id: "activity", href: "/dashboard/activity", label: "Activity", icon: History },
  { id: "team", href: "/dashboard/team", label: "Team", icon: Users, managersOnly: true },
];

const SIDEBAR_KEY = "okr-sidebar-expanded";

type Crumb = { href: string; name: string };

/** The page's place in the workspace. A page opened from another page names that page too. */
function trail(pathname: string, workspaceName: string): Crumb[] {
  const root = { href: "/dashboard", name: workspaceName };
  if (pathname === "/dashboard/check-in-batch") {
    return [root, { href: "/dashboard/goals", name: "Goals" }, { href: pathname, name: "Batch check-ins" }];
  }
  const page = navItems.find((item) => item.href === "/dashboard" ? pathname === "/dashboard" : pathname.startsWith(item.href)) ?? navItems[0];
  return [root, { href: page.href, name: page.label }];
}

function useTheme() {
  const [isDark, setIsDark] = useState(false);
  useEffect(() => { setIsDark(document.documentElement.classList.contains("dark")); }, []);
  function toggle() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    window.localStorage.setItem("okr-theme", next ? "dark" : "light");
    setIsDark(next);
  }
  return { isDark, toggle };
}

function Breadcrumbs({ crumbs, onNavigate, className }: { crumbs: Crumb[]; onNavigate: (href: string) => void; className?: string }) {
  return (
    <nav aria-label="Breadcrumb" className={cn("min-w-0", className)}>
      <ol className="flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
        {crumbs.map(({ href, name }, index) => {
          const current = index === crumbs.length - 1;
          return (
            <Fragment key={name}>
              {index > 0 && <li role="presentation" aria-hidden="true"><ChevronRight className="size-3.5" /></li>}
              <li className={current ? "shrink-0" : "min-w-0"}>
                {current ? <span aria-current="page" className="text-foreground">{name}</span> : (
                  <Link href={href} title={name} onNavigate={(event) => { event.preventDefault(); onNavigate(href); }} className="flex h-11 items-center transition-colors hover:text-foreground">
                    <span className="truncate">{name}</span>
                  </Link>
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}

const itemClass =
  "w-full rounded-md text-left text-sidebar-foreground transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-ring";

function SidebarTip({ show, label, children }: { show: boolean; label: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {show && <TooltipContent side="right" sideOffset={8}>{label}</TooltipContent>}
    </Tooltip>
  );
}

function NavList({ items, expanded, path, onNavigate }: {
  items: NavItem[];
  expanded: boolean;
  path: string;
  onNavigate: (href: string) => void;
}) {
  return (
    <div data-slide-track="">
      <SlideMark className="rounded-md bg-[var(--nav-active)]" />
      <ul data-nav-group="">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = item.href === "/dashboard"
            ? path === "/dashboard"
            : path.startsWith(item.href) || (item.id === "goals" && path === "/dashboard/check-in-batch");
          return (
            <li key={item.id}>
              <SidebarTip show={!expanded} label={item.label}>
                <Link
                  href={item.href}
                  prefetch
                  onNavigate={(event) => { event.preventDefault(); onNavigate(item.href); }}
                  aria-label={item.label}
                  aria-current={isActive ? "page" : undefined}
                  data-ui="destination"
                  className={itemClass}
                >
                  <Icon aria-hidden="true" />
                  {expanded && <span data-nav-label="" className="truncate">{item.label}</span>}
                </Link>
              </SidebarTip>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** What belongs to the workspace rather than a page: which one is open, and what happened in it. */
function SidebarFooter({ workspace, expanded, onNavigate }: { workspace: Workspace; expanded: boolean; onNavigate?: () => void }) {
  return (
    <div data-nav-group="" className="border-t border-sidebar-border p-2">
      <WorkspaceSwitcher workspace={workspace} expanded={expanded} className={itemClass} />
      <NotificationBell expanded={expanded} itemClass={itemClass} onNavigate={onNavigate} />
    </div>
  );
}

function AccountMenu({ workspace, onSignOut }: { workspace: Workspace; onSignOut: () => void }) {
  const { isDark, toggle } = useTheme();
  const { user, company } = workspace;
  const avatar = (
    <span data-ui="avatar" className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold" style={avatarColor(user.name)} aria-hidden="true">
      {initials(user.name)}
    </span>
  );
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger data-ui="account" aria-label={`Account menu for ${user.name}`} className="flex min-h-11 shrink-0 items-center gap-1 rounded-md px-1.5 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent">
        {avatar}
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={8} collisionPadding={16} className="w-max min-w-60 max-w-[min(20rem,calc(100vw-2rem))]">
        <DropdownMenuLabel className="flex items-center gap-3 font-normal">
          {avatar}
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="flex min-w-0 items-center gap-2">
              <span data-account-name="" title={user.name} className="truncate text-sm font-semibold">{user.name}</span>
              <Badge variant="secondary" className="shrink-0 font-normal capitalize text-muted-foreground">{company.role}</Badge>
            </span>
            <span data-account-email="" title={user.email} className="truncate text-xs text-muted-foreground">{user.email}</span>
            <span title={company.name} className="truncate text-xs text-muted-foreground">{company.name}</span>
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={(event) => { event.preventDefault(); toggle(); }}>
          {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
          <span>{isDark ? "Light theme" : "Dark theme"}</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onSignOut}>
          <LogOut aria-hidden="true" /><span>Sign out</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const PRODUCT = "Neander Goals & OKRs";

function Mark({ className }: { className?: string }) {
  return <Image data-ui="brand-mark" src="/product-mark.svg" alt="" aria-hidden="true" width={28} height={28} className={cn("size-7 shrink-0 rounded-full", className)} />;
}

function Brand() {
  return (
    <>
      <Mark />
      <span data-ui="brand-name" className="whitespace-nowrap text-sm font-semibold leading-5">{PRODUCT}</span>
    </>
  );
}

export function AppShell({
  workspace,
  onSignOut,
  notice,
  children,
}: {
  workspace: Workspace;
  onSignOut: () => void;
  peopleView?: boolean;
  /** Saved and failed messages. They sit outside the page, so they never replay its entrance. */
  notice?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The highlight moves on the click, before the next page is ready.
  const router = useRouter();
  const pathname = usePathname();
  const [moving, startMoving] = useTransition();
  const [destination, setDestination] = useState(pathname);
  const path = moving ? destination : pathname;
  // The shell only appears once the workspace has loaded, so the saved width is right from the first frame.
  const [expanded, setExpanded] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(SIDEBAR_KEY) === "1");
  const canManage = workspace.company.role !== "member";
  const crumbs = trail(path, workspace.company.name);
  const items = navItems.filter((item) => canManage || !item.managersOnly);

  useEffect(() => {
    if (!drawerOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [drawerOpen]);

  function navigate(href: string) {
    setDrawerOpen(false);
    setDestination(href);
    startMoving(() => router.push(href));
  }

  function toggleExpanded() {
    setExpanded((current) => {
      window.localStorage.setItem(SIDEBAR_KEY, current ? "0" : "1");
      return !current;
    });
  }

  return (
    <TooltipProvider delayDuration={150}>
      <div className="min-h-dvh bg-background">
        <aside
          aria-label="Sidebar"
          data-ui="sidebar"
          className={cn(
            "fixed inset-y-0 left-0 z-40 hidden flex-col overflow-hidden bg-sidebar text-sidebar-foreground shadow-[inset_-1px_0_0_var(--sidebar-border)] transition-[width] duration-200 md:flex",
            expanded ? "w-64" : "w-12",
          )}
        >
          <div data-nav-brand={expanded ? "" : undefined} className={cn("h-14 shrink-0", !expanded && "grid place-items-center")}>
            {expanded && <Brand />}
            <SidebarTip show label={expanded ? "Collapse sidebar" : "Expand sidebar"}>
              <button
                type="button"
                data-ui="rail-toggle"
                onClick={toggleExpanded}
                aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
                aria-expanded={expanded}
                className={cn(
                  "group/brand grid size-7 shrink-0 place-items-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
                  expanded ? "rounded-md text-sidebar-muted transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground" : "rounded-full bg-[var(--product-mark)] text-white",
                )}
              >
                {expanded ? <PanelLeftClose aria-hidden="true" className="size-4" /> : (
                  <>
                    <Mark className="group-hover/brand:hidden group-focus-visible/brand:hidden" />
                    <PanelLeftOpen aria-hidden="true" className="hidden size-4 group-hover/brand:block group-focus-visible/brand:block" />
                  </>
                )}
              </button>
            </SidebarTip>
          </div>
          <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto overflow-x-hidden px-2 pb-2 pt-3">
            <NavList items={items} expanded={expanded} path={path} onNavigate={navigate} />
          </nav>
          <SidebarFooter workspace={workspace} expanded={expanded} />
        </aside>

        <div className={cn("transition-[padding] duration-200", expanded ? "md:pl-64" : "md:pl-12")}>
          <header data-ui="shell-header" className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background px-4 md:px-6">
            <Button
              variant="ghost"
              size="icon"
              className="-ml-3 shrink-0 md:hidden"
              onClick={() => setDrawerOpen(true)}
              id="mobile-navigation-toggle"
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
            >
              <Menu className="size-5" />
            </Button>
            <Link href="/dashboard" onNavigate={(event) => { event.preventDefault(); navigate("/dashboard"); }} className="flex h-11 min-w-0 items-center gap-2 rounded-md hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden">
              <Brand />
            </Link>
            <Breadcrumbs crumbs={crumbs} onNavigate={navigate} className="max-md:hidden" />
            <div className="ml-auto flex shrink-0"><AccountMenu workspace={workspace} onSignOut={onSignOut} /></div>
          </header>
          {/* The phone header holds the product name, so the page's place gets its own row. */}
          <Breadcrumbs crumbs={crumbs} onNavigate={navigate} className="-mb-3 px-4 pt-1 md:hidden" />
          <main className="mx-auto max-w-[90rem] space-y-6 p-4 md:p-6">
            {notice}
            <PageEnter page={path}>{path === pathname ? children : <PageLoading path={path} />}</PageEnter>
          </main>
        </div>

        <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
            <DialogContent data-ui="drawer" data-motion="drawer" data-from="start" showCloseButton={false} aria-describedby={undefined} onCloseAutoFocus={(event) => { event.preventDefault(); document.getElementById("mobile-navigation-toggle")?.focus(); }} className="right-auto m-0 flex h-dvh w-72 max-w-[86%] flex-col gap-0 rounded-none border-0 border-r bg-sidebar p-0 text-sidebar-foreground sm:max-w-72">
              <DialogTitle className="sr-only">Navigation menu</DialogTitle>
              <div data-nav-brand="" className="h-14 shrink-0">
                <Brand />
                <Button variant="ghost" size="icon" className="-mr-2 ml-auto shrink-0" onClick={() => setDrawerOpen(false)} aria-label="Close navigation menu" autoFocus>
                  <X />
                </Button>
              </div>
              <nav aria-label="Mobile navigation" className="flex-1 overflow-y-auto px-2 pb-2 pt-3">
                <NavList items={items} expanded path={path} onNavigate={navigate} />
              </nav>
              <SidebarFooter workspace={workspace} expanded onNavigate={() => setDrawerOpen(false)} />
            </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
