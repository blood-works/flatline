// Lucide paths. Licence in public/licenses/lucide.txt.
const paths = {
  "arrow-right": "M5 12h14 M12 5l7 7-7 7",
  "arrow-up-right": "M7 7h10v10 M7 17 17 7",
  "book-open":
    "M12 5v16 M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5a3 3 0 0 1 3 3 3 3 0 0 1 3-3z",
  download: "M12 15V3 M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5",
  check: "M20 6 9 17l-5-5",
  play: "M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z",
};
export function Icon({ name }: { name: keyof typeof paths | "pause" }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      stroke="currentColor"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      {name === "pause" ? (
        <>
          <rect x="14" y="3" width="5" height="18" rx="1" />
          <rect x="5" y="3" width="5" height="18" rx="1" />
        </>
      ) : (
        <path d={paths[name]} />
      )}
    </svg>
  );
}
