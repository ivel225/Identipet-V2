import { ButtonLink, Card } from "@/components/ui/primitives";

export default function NotFound() {
  return (
    <Card className="text-center">
      <div aria-hidden="true" className="text-3xl">
        🐾
      </div>
      <h1 className="mt-2 text-base font-semibold">Record not found</h1>
      <p className="text-text-muted mx-auto mt-1 max-w-prose text-sm">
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
