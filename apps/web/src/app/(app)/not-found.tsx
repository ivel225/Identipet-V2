import { ButtonLink, Card } from "@/components/ui/primitives";
import { PawMark } from "@/components/ui/icons";

export default function NotFound() {
  return (
    <Card className="px-6 py-10 text-center">
      <div className="bg-surface-sunken text-text-subtle mx-auto grid size-11 place-items-center rounded-full">
        <PawMark size={22} />
      </div>
      <h1 className="mt-4 text-base font-semibold tracking-tight">Record not found</h1>
      <p className="text-text-muted mx-auto mt-1.5 max-w-[52ch] text-sm leading-relaxed">
        This record does not exist, or it has been archived. Archived records stay in the system for
        audit purposes but are hidden from normal searches.
      </p>
      <div className="mt-3 flex justify-center gap-2">
        <ButtonLink href="/pets" variant="secondary">
          Browse pets
        </ButtonLink>
        <ButtonLink href="/">Dashboard</ButtonLink>
      </div>
    </Card>
  );
}
