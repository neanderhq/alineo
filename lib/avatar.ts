/** Soft, readable avatar colours for light and dark, picked from a stable hash of the person's name or id. */
const PALETTE = [
  { bg: "light-dark(#e0f2fe, #0c3148)", fg: "light-dark(#075985, #bae6fd)" },
  { bg: "light-dark(#ede9fe, #322659)", fg: "light-dark(#5b21b6, #ddd6fe)" },
  { bg: "light-dark(#fce7f3, #4a1a33)", fg: "light-dark(#9d174d, #fbcfe8)" },
  { bg: "light-dark(#dcfce7, #143823)", fg: "light-dark(#166534, #bbf7d0)" },
  { bg: "light-dark(#fef3c7, #453c1d)", fg: "light-dark(#92400e, #efe3b8)" },
  { bg: "light-dark(#ffe4e6, #4c1a24)", fg: "light-dark(#9f1239, #fecdd3)" },
  { bg: "light-dark(#e0e7ff, #272a5c)", fg: "light-dark(#3730a3, #c7d2fe)" },
  { bg: "light-dark(#ccfbf1, #113b37)", fg: "light-dark(#115e59, #99f6e4)" },
];

export function avatarColor(seed: string) {
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const { bg, fg } = PALETTE[hash % PALETTE.length];
  return { backgroundColor: bg, color: fg };
}

export function initials(name: string) {
  return name.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "U";
}
