// Frequently used language memory (localStorage-backed).
const FREQ_KEY = "voxbridge_frequent_langs";

export function bumpFrequent(codes: string[]) {
  if (typeof window === "undefined") return;
  try {
    const cur: string[] = JSON.parse(localStorage.getItem(FREQ_KEY) || "[]");
    const next = [...codes, ...cur.filter((c) => !codes.includes(c))].slice(0, 8);
    localStorage.setItem(FREQ_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

export function getFrequent(): string[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(FREQ_KEY) || "[]");
  } catch {
    return [];
  }
}
