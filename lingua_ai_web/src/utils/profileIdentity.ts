const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function profileInitials(name?: string): string {
  const value = name?.trim();
  if (!value || value.includes("@")) return "";
  const words = value.split(/\s+/u).map(word =>
    Array.from(graphemes.segment(word), item => item.segment).find(cluster => /\p{L}/u.test(cluster))
  ).filter((cluster): cluster is string => !!cluster);
  if (!words.length) return "";
  const initial = (cluster: string) => {
    const upper = cluster.toUpperCase();
    return Array.from(graphemes.segment(upper)).length === 1 ? upper : cluster;
  };
  return initial(words[0]) + (words.length > 1 ? initial(words[words.length - 1]) : "");
}
