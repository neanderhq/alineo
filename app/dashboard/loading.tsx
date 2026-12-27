"use client";

import { usePathname } from "next/navigation";
import { PageLoading } from "@/components/okr/page-loading";

export default function DashboardLoading() {
  return <PageLoading path={usePathname()} />;
}
