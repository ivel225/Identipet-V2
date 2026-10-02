/**
 * What a record still lacks, as plain amber labels: "No contact number",
 * "No email".
 *
 * The same treatment the owners list has long given "No household location",
 * so one gap and five gaps read the same way. None of these fields is
 * required to save, and nothing afterwards said what a record still lacked —
 * these do, wherever the record appears.
 *
 * Text rather than a chip: a missing email is not an error, and a row of
 * bordered warnings would shout louder than the record's own name.
 */
export function MissingInfo({ items }: { items: string[] }) {
  if (items.length === 0) return null;

  return (
    <>
      {items.map((item) => (
        <span key={item} data-testid="missing-info" className="text-warning text-xs font-medium">
          {item}
        </span>
      ))}
    </>
  );
}
