// The number is decoration for people who see it; the label carries it for everyone else.
export function CountBadge({ value }: { value: number }) {
  return <span data-count-badge="" aria-hidden="true">{value > 99 ? "99+" : value}</span>
}
