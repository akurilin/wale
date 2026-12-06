/**
 * Curated, high-legibility highlight & badge palette for distinguishing
 * multiple reviewers on the owner's `/d/[docId]/feedback` review page.
 */
export type ReviewerColorPalette = {
  id: string;
  dot: string;
  badgeBg: string;
  badgeText: string;
  highlightIdle: string;
  highlightHover: string;
  highlightActive: string;
  cardIdle: string;
  cardHover: string;
  cardActive: string;
  quoteBorder: string;
};

const PALETTES: readonly ReviewerColorPalette[] = [
  {
    id: "indigo",
    dot: "bg-[#4F63D2]",
    badgeBg: "bg-[#EEF1FD]",
    badgeText: "text-[#3647A8]",
    highlightIdle: "bg-[#E0E7FF]/70 border-[#818CF8]/80",
    highlightHover: "bg-[#C7D2FE]/80 border-[#6366F1]",
    highlightActive: "bg-[#C7D2FE]/95 border-[#4F46E5]",
    cardIdle: "border-[#C7D2FE] bg-[#F7F9FF]/95 hover:border-[#818CF8]",
    cardHover: "border-[#A5B4FC] bg-[#F1F5FF] shadow-sm",
    cardActive: "border-[#6366F1] bg-[#EEF2FF] shadow-md ring-1 ring-[#A5B4FC]/70",
    quoteBorder: "border-[#818CF8]",
  },
  {
    id: "rose",
    dot: "bg-[#D94A76]",
    badgeBg: "bg-[#FDECF2]",
    badgeText: "text-[#A52A52]",
    highlightIdle: "bg-[#FCE7F3]/75 border-[#F472B6]/80",
    highlightHover: "bg-[#FBCFE8]/85 border-[#EC4899]",
    highlightActive: "bg-[#FBCFE8]/95 border-[#DB2777]",
    cardIdle: "border-[#FBCFE8] bg-[#FFF7FA]/95 hover:border-[#F472B6]",
    cardHover: "border-[#F9A8D4] bg-[#FEF0F5] shadow-sm",
    cardActive: "border-[#EC4899] bg-[#FDF2F8] shadow-md ring-1 ring-[#F9A8D4]/70",
    quoteBorder: "border-[#F472B6]",
  },
  {
    id: "sky",
    dot: "bg-[#0284C7]",
    badgeBg: "bg-[#E6F4FD]",
    badgeText: "text-[#075985]",
    highlightIdle: "bg-[#E0F2FE]/75 border-[#38BDF8]/80",
    highlightHover: "bg-[#BAE6FD]/85 border-[#0EA5E9]",
    highlightActive: "bg-[#BAE6FD]/95 border-[#0284C7]",
    cardIdle: "border-[#BAE6FD] bg-[#F4FAFF]/95 hover:border-[#38BDF8]",
    cardHover: "border-[#7DD3FC] bg-[#EDF7FF] shadow-sm",
    cardActive: "border-[#0EA5E9] bg-[#F0F9FF] shadow-md ring-1 ring-[#7DD3FC]/70",
    quoteBorder: "border-[#38BDF8]",
  },
  {
    id: "violet",
    dot: "bg-[#7C3AED]",
    badgeBg: "bg-[#F3EEFE]",
    badgeText: "text-[#5B21B6]",
    highlightIdle: "bg-[#EDE9FE]/75 border-[#A78BFA]/80",
    highlightHover: "bg-[#DDD6FE]/85 border-[#8B5CF6]",
    highlightActive: "bg-[#DDD6FE]/95 border-[#7C3AED]",
    cardIdle: "border-[#DDD6FE] bg-[#FAF8FF]/95 hover:border-[#A78BFA]",
    cardHover: "border-[#C4B5FD] bg-[#F4F0FF] shadow-sm",
    cardActive: "border-[#8B5CF6] bg-[#F5F3FF] shadow-md ring-1 ring-[#C4B5FD]/70",
    quoteBorder: "border-[#A78BFA]",
  },
  {
    id: "amber",
    dot: "bg-[#C97A16]",
    badgeBg: "bg-[#FEF4E2]",
    badgeText: "text-[#8F520B]",
    highlightIdle: "bg-[#FEF3C7]/70 border-[#F59E0B]/75",
    highlightHover: "bg-[#FDE68A]/80 border-[#D97706]",
    highlightActive: "bg-[#FDE68A]/95 border-[#B45309]",
    cardIdle: "border-[#FDE68A] bg-[#FFFDF4]/95 hover:border-[#F59E0B]",
    cardHover: "border-[#FCD34D] bg-[#FFFBEB] shadow-sm",
    cardActive: "border-[#D97706] bg-[#FFFBEB] shadow-md ring-1 ring-[#FCD34D]/70",
    quoteBorder: "border-[#F59E0B]",
  },
];

export const DEFAULT_REVIEWER_PALETTE = PALETTES[0];

/** Deterministic color assignment per reviewer authorId. */
export function getReviewerPalette(authorId: string): ReviewerColorPalette {
  let hash = 0;
  for (let i = 0; i < authorId.length; i++) {
    hash = (hash * 31 + authorId.charCodeAt(i)) | 0;
  }
  const index = Math.abs(hash) % PALETTES.length;
  return PALETTES[index] ?? DEFAULT_REVIEWER_PALETTE;
}
