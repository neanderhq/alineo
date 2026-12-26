"use client";

import Image from "next/image";
import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  BarChart3,
  CalendarRange,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUpDown,
  History,
  Home,
  LogOut,
  ListChecks,
  Menu,
  Moon,
  Sun,
  Target,
  TrendingUp,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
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

const extraLabels: Record<string, string> = {
  "/dashboard/check-in-batch": "Batch check-ins",
  "/dashboard/alignment": "Alignment",
  "/dashboard/people": "Team",
};

function pageLabel(pathname: string) {
  if (extraLabels[pathname]) return extraLabels[pathname];
  const match = [...navItems].reverse().find((item) => item.href === "/dashboard" ? pathname === "/dashboard" : pathname.startsWith(item.href));
  return match?.label ?? "Home";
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

function TopBar({ workspace, path }: { workspace: Workspace; path: string }) {
  return (
    <header className="app-topbar sticky top-0 z-30 hidden h-14 items-center border-b bg-background/90 px-6 backdrop-blur md:flex">
      <nav aria-label="Breadcrumb">
        <ol className="flex items-center gap-2 text-sm">
          <li className="text-muted-foreground">{workspace.company.name}</li>
          <li aria-hidden="true" className="text-muted-foreground/60">/</li>
          <li aria-current="page" className="font-medium text-foreground">{pageLabel(path)}</li>
        </ol>
      </nav>
    </header>
  );
}

const itemClass =
  "flex h-10 w-full items-center gap-3 rounded-lg px-3 text-sm font-medium text-sidebar-muted transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring";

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
    <SlideMark className="rounded-lg bg-brand-teal" />
    <ul className="grid gap-1">
      {items.map((item) => {
        const Icon = item.icon;
        const isActive = item.href === "/dashboard"
          ? path === "/dashboard"
          : path.startsWith(item.href);
        return (
          <li key={item.id}>
            <SidebarTip show={!expanded} label={item.label}>
              <Link
                href={item.href}
                prefetch
                onNavigate={(event) => { event.preventDefault(); onNavigate(item.href); }}
                aria-label={item.label}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  itemClass,
                  !expanded && "justify-center px-0",
                  isActive && "bg-brand-teal text-sidebar hover:bg-brand-teal hover:text-sidebar",
                )}
              >
                <Icon className="size-5 shrink-0" aria-hidden="true" />
                {expanded && <span className="truncate">{item.label}</span>}
              </Link>
            </SidebarTip>
          </li>
        );
      })}
    </ul>
    </div>
  );
}

function SidebarFooter({ workspace, expanded, onSignOut, onNavigate }: {
  workspace: Workspace;
  expanded: boolean;
  onSignOut: () => void;
  onNavigate?: () => void;
}) {
  const { isDark, toggle } = useTheme();
  const profileLabel = `${workspace.user.name} · ${workspace.user.email} · ${workspace.company.role}`;
  return (
    <div className="grid gap-1 border-t border-sidebar-border pt-3">
      <NotificationBell expanded={expanded} itemClass={itemClass} onNavigate={onNavigate} />
      <DropdownMenu>
        <SidebarTip show={!expanded} label={profileLabel}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Account menu for ${workspace.user.name}`}
              className={cn("flex w-full items-center gap-3 rounded-lg py-1.5 text-left transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring", expanded ? "px-1.5" : "justify-center")}
            >
              <span className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold" style={avatarColor(workspace.user.name)} aria-hidden="true">
                {initials(workspace.user.name)}
              </span>
              {expanded && (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-sidebar-foreground">{workspace.user.name}</span>
                    <span className="block truncate text-xs capitalize text-sidebar-muted">{workspace.company.role} · {workspace.company.name}</span>
                  </span>
                  <ChevronsUpDown className="size-4 shrink-0 text-sidebar-muted" aria-hidden="true" />
                </>
              )}
            </button>
          </DropdownMenuTrigger>
        </SidebarTip>
        <DropdownMenuContent side={expanded ? "top" : "right"} align={expanded ? "start" : "end"} className="w-60">
          <DropdownMenuLabel className="font-normal">
            <span className="block truncate text-sm font-semibold">{workspace.user.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{workspace.user.email}</span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={(event) => { event.preventDefault(); toggle(); }}>
            {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
            {isDark ? "Light theme" : "Dark theme"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => { onNavigate?.(); onSignOut(); }}>
            <LogOut aria-hidden="true" /> Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function Logo() {
  return <Image src="/product-mark.svg" alt="" aria-hidden="true" width={28} height={28} className="size-7 shrink-0" />;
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
          className={cn(
            "group/sidebar fixed inset-y-0 left-0 z-40 hidden flex-col border-r border-sidebar-border bg-sidebar px-3 py-4 text-sidebar-foreground transition-[width] duration-200 md:flex",
            expanded ? "w-64" : "w-[4.5rem]",
          )}
        >
          <div className={cn("relative -mt-4 mb-2 flex h-14 shrink-0 items-center gap-1", expanded ? "px-0.5" : "justify-center")}>
            <span className={cn("flex min-w-0 items-center gap-2", !expanded && "transition-opacity group-hover/sidebar:opacity-0 group-has-[:focus-visible]/sidebar:opacity-0")}>
              <Logo />
              {expanded && <span className="truncate text-sm font-semibold leading-5 tracking-[-0.01em]">Neander Goals & OKRs</span>}
            </span>
            <button
              type="button"
              onClick={toggleExpanded}
              aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
              aria-expanded={expanded}
              className={cn(
                "grid size-8 place-items-center rounded-md text-sidebar-muted opacity-0 transition-opacity hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring group-hover/sidebar:opacity-100",
                expanded ? "ml-auto" : "absolute inset-0 m-auto",
              )}
            >
              {expanded ? <ChevronsLeft className="size-4" /> : <ChevronsRight className="size-4" />}
            </button>
          </div>
          {expanded && (
            <div className="mb-4 min-w-0">
              <WorkspaceSwitcher workspace={workspace} />
            </div>
          )}
          <nav aria-label="Primary navigation" className="flex-1 overflow-y-auto">
            <NavList items={items} expanded={expanded} path={path} onNavigate={navigate} />
          </nav>
          <SidebarFooter workspace={workspace} expanded={expanded} onSignOut={onSignOut} />
        </aside>

        <header className="sticky top-0 z-40 flex h-14 items-center justify-between gap-3 border-b border-sidebar-border bg-sidebar px-4 text-sidebar-foreground md:hidden">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              className="touch-target rounded-md p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
              onClick={() => setDrawerOpen(true)}
              id="mobile-navigation-toggle"
              aria-label="Open navigation menu"
              aria-expanded={drawerOpen}
            >
              <Menu className="size-5" />
            </button>
            <Logo />
            <div className="min-w-0 flex-1">
              <WorkspaceSwitcher workspace={workspace} />
            </div>
          </div>
        </header>

        <div className={cn("transition-[padding] duration-200", expanded ? "md:pl-64" : "md:pl-[4.5rem]")}>
          <TopBar workspace={workspace} path={path} />
          <main className="mx-auto max-w-[90rem] space-y-6 p-4 md:p-6">
            {notice}
            <PageEnter page={path}>{path === pathname ? children : <PageLoading path={path} />}</PageEnter>
          </main>
        </div>

        <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
            <DialogContent data-motion="drawer" data-from="start" showCloseButton={false} aria-describedby={undefined} onCloseAutoFocus={(event) => { event.preventDefault(); document.getElementById("mobile-navigation-toggle")?.focus(); }} className="right-auto m-0 flex h-dvh w-[86%] max-w-xs flex-col gap-4 rounded-none border-0 bg-sidebar p-4 text-sidebar-foreground sm:max-w-xs">
              <DialogTitle className="sr-only">Navigation menu</DialogTitle>
              <div className="flex items-center justify-between">
                <div className="flex min-w-0 items-center gap-2 flex-1 pr-2">
                  <Logo />
                  <div className="min-w-0 flex-1">
                    <WorkspaceSwitcher workspace={workspace} />
                  </div>
                </div>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground"
                  onClick={() => setDrawerOpen(false)}
                  aria-label="Close navigation menu"
                  autoFocus
                >
                  <X className="size-5" />
                </Button>
              </div>
              <nav aria-label="Mobile navigation" className="flex-1 overflow-y-auto">
                <NavList items={items} expanded path={path} onNavigate={navigate} />
              </nav>
              <SidebarFooter workspace={workspace} expanded onSignOut={onSignOut} onNavigate={() => setDrawerOpen(false)} />
            </DialogContent>
        </Dialog>
      </div>
    </TooltipProvider>
  );
}
