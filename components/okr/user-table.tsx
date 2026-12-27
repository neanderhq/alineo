"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, MoreHorizontal, Pencil, Search, SlidersHorizontal, UserX } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { avatarColor, initials } from "@/lib/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CountBadge } from "@/components/okr/count-badge";
import { RowsLoading } from "@/components/okr/page-loading";
import { downloadCsv, filterUsers, splitName, usersCsv, type DirectoryMember, type UserSort } from "@/lib/people";

export function UserTable<Member extends DirectoryMember>({ members, teams, currentUserId, isAdmin, busy, loading, onEdit, onDeactivate }: {
  members: Member[];
  teams: { id: string; name: string }[];
  currentUserId: string;
  isAdmin: boolean;
  busy: boolean;
  loading: boolean;
  onEdit: (member: Member) => void;
  onDeactivate: (member: Member) => void;
}) {
  const [filters, setFilters] = useState({ search: "", role: "all", status: "all", team: "all" });
  const [waited] = useState(loading);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sort, setSort] = useState<UserSort>("email");
  const [descending, setDescending] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const filtered = filterUsers(members, filters, sort, descending);
  const selected = filtered.filter((member) => selection.includes(member.id));
  const filterCount = [filters.role, filters.status, filters.team].filter((value) => value !== "all").length;
  const activeAdmins = members.filter((member) => member.role === "admin" && member.isActive).length;

  function changeFilter(key: keyof typeof filters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
    setSelection([]);
  }

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" aria-hidden="true" />
          <Input aria-label="Search users by name, email or ID" placeholder="Search users" className="pl-9" value={filters.search} onChange={(event) => changeFilter("search", event.target.value)} />
        </div>
        <Button variant="outline" aria-expanded={filtersOpen} aria-controls="user-filters" aria-label={filterCount ? `Filters, ${filterCount}` : undefined} onClick={() => setFiltersOpen(!filtersOpen)}><SlidersHorizontal /><span className="inline-flex items-center">Filters{filterCount > 0 && <CountBadge value={filterCount} />}</span></Button>
        <Button variant="outline" disabled={!filtered.length} aria-label={loading ? undefined : selected.length ? `Export selected, ${selected.length}` : `Export filtered, ${filtered.length}`} onClick={() => downloadCsv(selected.length ? "selected-users.csv" : "filtered-users.csv", usersCsv(selected.length ? selected : filtered))}><Download /><span className="inline-flex items-center">{selected.length ? "Export selected" : "Export filtered"}{!loading && <CountBadge value={selected.length || filtered.length} />}</span></Button>
      </div>
      <div id="user-filters" data-disclosure={filtersOpen ? "open" : "closed"} inert={!filtersOpen}><div>
        <div className="grid gap-4 border-y bg-background p-5 sm:grid-cols-3 sm:p-6">
          {([
            ["role", "Role", [["all", "All roles"], ["admin", "Admin"], ["manager", "Manager"], ["member", "Member"]]],
            ["status", "Status", [["all", "All statuses"], ["active", "Active"], ["inactive", "Inactive"]]],
            ["team", "Team", [["all", "All teams"], ["none", "No team"], ...teams.map((team) => [team.id, team.name])]],
          ] as const).map(([key, label, options]) => (
            <Field key={key}><FieldLabel htmlFor={`filter-${key}`}>{label}</FieldLabel>
              <Select value={filters[key]} onValueChange={(value) => changeFilter(key, value)}>
                <SelectTrigger id={`filter-${key}`} className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>{options.map(([value, text]) => <SelectItem key={value} value={value}>{text}</SelectItem>)}</SelectContent>
              </Select>
            </Field>
          ))}
        </div>
      </div></div>
      {loading ? <div className="border-t p-4"><RowsLoading label="Loading users" /></div> : <div data-content-enter={waited ? "" : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-2.5 text-sm text-muted-foreground" role="status">
        <span>{`${filtered.length} ${filtered.length === 1 ? "user" : "users"} · ${selected.length} selected`}</span>
        {selection.length > 0 && <Button variant="ghost" size="sm" onClick={() => setSelection([])}>Clear selection</Button>}
        <span className="text-xs">Export includes {selected.length ? "selected users only" : "all filtered users"}. Changing filters clears selection.</span>
      </div>
      <Table>
        <TableHeader><TableRow>
          <TableHead className="w-14 pl-6 [&:has([role=checkbox])]:pr-4"><Checkbox aria-label="Select all filtered users" disabled={!filtered.length} checked={selected.length > 0 && selected.length === filtered.length ? true : selected.length ? "indeterminate" : false} onCheckedChange={(checked) => setSelection(checked === true ? filtered.map((member) => member.id) : [])} /></TableHead>
          {([["firstName", "Name"], ["role", "Role"], ["status", "Status"]] as const).map(([key, label]) => (
            <TableHead key={key} aria-sort={sort === key ? descending ? "descending" : "ascending" : "none"}>
              <Button variant="ghost" className="-ml-3 justify-between gap-6" onClick={() => { setSort(key); setDescending(sort === key ? !descending : false); }}>{label}{sort === key ? descending ? <ArrowDown /> : <ArrowUp /> : <ArrowUpDown className="text-muted-foreground" />}</Button>
            </TableHead>
          ))}
          {isAdmin && <TableHead className="text-right pr-6"><span className="sr-only">Actions</span></TableHead>}
        </TableRow></TableHeader>
        <TableBody>
          {filtered.map((member) => (
            <TableRow key={member.id} data-state={selection.includes(member.id) ? "selected" : undefined}>
              <TableCell className="pl-6"><Checkbox aria-label={`Select ${member.email}`} checked={selection.includes(member.id)} onCheckedChange={(checked) => setSelection((current) => checked === true ? [...current, member.id] : current.filter((id) => id !== member.id))} /></TableCell>
              <TableCell><div className="flex min-w-0 items-center gap-3"><span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-semibold" style={avatarColor(member.name || member.email)}>{initials(member.name || member.email)}</span><span className="min-w-0"><span className="block truncate font-medium">{member.name || splitName(member.name).firstName || member.email}{member.userId === currentUserId && <span className="font-normal text-muted-foreground"> (you)</span>}</span><span className="block max-w-64 truncate text-xs text-muted-foreground" title={member.userId}>{member.email}</span></span></div></TableCell>
              <TableCell className="capitalize">{member.role}</TableCell>
              <TableCell><Badge variant={member.isActive ? "success" : "outline"}>{member.isActive ? "Active" : "Inactive"}</Badge></TableCell>
              {isAdmin && <TableCell className="pr-6 text-right">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" disabled={busy} aria-label={`More actions for ${member.email}`}><MoreHorizontal /></Button></DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onEdit(member)}><Pencil aria-hidden="true" />Edit</DropdownMenuItem>
                    {member.isActive && <DropdownMenuItem variant="destructive" disabled={member.userId === currentUserId || (member.role === "admin" && activeAdmins <= 1)} onSelect={() => onDeactivate(member)}><UserX aria-hidden="true" />Deactivate</DropdownMenuItem>}
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>}
            </TableRow>
          ))}
          {!filtered.length && <TableRow><TableCell colSpan={isAdmin ? 5 : 4} className="h-40 text-center text-muted-foreground">{members.length ? "No users match your search or filters." : "No users available. Check any loading error above."}</TableCell></TableRow>}
        </TableBody>
      </Table>
      </div>}
    </div>
  );
}
