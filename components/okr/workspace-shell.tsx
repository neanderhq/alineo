"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, useTransition, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { BarChart3, Bell, CalendarRange, History, Home, ListChecks, Moon, Sun, Target, TrendingUp, Users, type LucideIcon } from "lucide-react";
import type { Workspace } from "@/app/types";
import { PageEnter } from "@/components/motion/motion";
import { NOTIFICATIONS, NotificationsButton, NotificationsProvider, useNotifications } from "@/components/okr/notifications";
import { PageLoading } from "@/components/okr/page-loading";
import { useWorkspaceSwitcher } from "@/components/okr/workspace-switcher";
import { AppShell } from "@/components/shell/app-shell";
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { humanize } from "@/lib/status";

const pages: { href: string; label: string; icon: LucideIcon; managersOnly?: boolean }[] = [
  { href: "/dashboard", label: "Home", icon: Home },
  { href: "/dashboard/goals", label: "Goals", icon: Target },
  { href: "/dashboard/check-in-queue", label: "Check-in queue", icon: ListChecks, managersOnly: true },
  { href: "/dashboard/cycles", label: "Cycles", icon: CalendarRange },
  { href: "/dashboard/reports", label: "Reports", icon: BarChart3 },
  { href: "/dashboard/insights", label: "Insights", icon: TrendingUp },
  { href: "/dashboard/activity", label: "Activity", icon: History },
  { href: "/dashboard/team", label: "Team", icon: Users, managersOnly: true },
];

/** The page's destination. A page opened from another page belongs to that page. */
function place(pathname: string, workspaceName: string) {
  const root = { href: "/dashboard", label: workspaceName };
  if (pathname === "/dashboard/check-in-batch") {
    return { current: "/dashboard/goals", crumbs: [root, { href: "/dashboard/goals", label: "Goals" }, { label: "Batch check-ins" }] };
  }
  const page = pages.find(({ href }) => href === "/dashboard" ? pathname === href : pathname.startsWith(href)) ?? pages[0];
  return { current: page.href, crumbs: [root, { label: page.label }] };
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

/** Notifications open beside the sidebar. Every other destination is a page. */
function ShellLink({ href, ...props }: ComponentProps<typeof Link>) {
  if (href === NOTIFICATIONS) return <NotificationsButton {...(props as ComponentProps<"button">)} />;
  return <Link href={href} prefetch {...props} />;
}

export function WorkspaceShell({ workspace, onSignOut, signingOut, notice, children }: {
  workspace: Workspace;
  onSignOut: () => void;
  signingOut: boolean;
  /** Saved and failed messages. They sit outside the page, so they never replay its entrance. */
  notice?: ReactNode;
  children: ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  // The highlight moves on the click, before the next page is ready.
  const [moving, startMoving] = useTransition();
  const [destination, setDestination] = useState(pathname);
  const path = moving ? destination : pathname;
  const { isDark, toggle } = useTheme();
  const notifications = useNotifications();
  const switcher = useWorkspaceSwitcher(workspace);
  const { user, company } = workspace;
  const canManage = company.role !== "member";

  function navigate(event: MouseEvent, href: string) {
    if (href === NOTIFICATIONS) return;
    event.preventDefault();
    setDestination(href);
    startMoving(() => router.push(href));
  }

  return (
    <NotificationsProvider value={notifications}>
      <AppShell
        {...place(path, company.name)}
        brand={{ name: "Neander Goals & OKRs", href: "/dashboard", mark: <Image src="/product-mark.svg" alt="" width={28} height={28} /> }}
        workspace={{ name: company.name, menu: switcher.menu }}
        groups={[{ caption: "Workspace", items: pages.filter((page) => canManage || !page.managersOnly) }]}
        manage={[{ href: NOTIFICATIONS, label: "Notifications", icon: Bell, count: notifications.unread || undefined }]}
        account={{
          name: user.name, role: humanize(company.role), signOut: onSignOut, signingOut,
          menu: (
            <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-56">
              <DropdownMenuLabel data-account-email="" title={user.email} className="truncate text-xs font-normal text-muted-foreground">{user.email}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={(event) => { event.preventDefault(); toggle(); }}>
                {isDark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
                <span>{isDark ? "Light theme" : "Dark theme"}</span>
              </DropdownMenuItem>
            </DropdownMenuContent>
          ),
        }}
        link={ShellLink}
        onNavigate={navigate}
      >
        {notice}
        <PageEnter page={path}>{path === pathname ? children : <PageLoading path={path} />}</PageEnter>
      </AppShell>
      {switcher.dialogs}
    </NotificationsProvider>
  );
}
