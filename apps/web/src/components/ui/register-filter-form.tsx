import { LiveSearchInput } from "@/components/ui/live-search-input";
import {
  hasRegisterFilters,
  SPECIES_OPTIONS,
  STATUS_OPTIONS,
  type RegisterFilters,
} from "@/lib/data/register-filters";
import type { Barangay } from "@identipet/domain";

const field =
  "border-border-strong bg-surface-raised min-h-11 w-full min-w-0 rounded-lg border px-3 py-2 text-sm";

export function RegisterFilterForm({
  kind,
  filters,
  barangays,
  pageSize,
}: {
  kind: "owners" | "pets";
  filters: RegisterFilters;
  barangays: Barangay[];
  pageSize?: number;
}) {
  const pets = kind === "pets";
  const base = pets ? "/pets" : "/owners";
  const searchId = pets ? "pet-search" : "owner-search";
  return (
    <div className="mb-4 flex flex-wrap items-end gap-2">
      <form
        action={base}
        role="search"
        className="grid min-w-0 flex-1 grid-cols-2 items-end gap-2 lg:flex"
      >
        {pageSize ? <input type="hidden" name="pageSize" value={pageSize} /> : null}
        <div className="col-span-2 min-w-0 lg:flex-1">
          <label htmlFor={searchId} className="sr-only">
            {pets
              ? "Search pets by name, breed, colour or distinguishing marks"
              : "Search owners by name, contact number or address"}
          </label>
          <LiveSearchInput
            id={searchId}
            name="q"
            type="search"
            defaultValue={filters.query ?? ""}
            placeholder={
              pets ? "Search by name, breed or markings" : "Search by name, number or address"
            }
            className={field}
          />
        </div>
        {pets ? (
          <FilterSelect
            name="species"
            label="Species"
            value={filters.species}
            options={SPECIES_OPTIONS}
          />
        ) : null}
        <FilterSelect
          name="barangay"
          label="Barangay"
          value={filters.barangayId}
          options={[
            { value: "", label: "Any barangay" },
            ...barangays.map(({ id, name }) => ({ value: id, label: name })),
          ]}
        />
        <FilterSelect
          name="status"
          label="Status"
          value={filters.status}
          options={STATUS_OPTIONS}
        />
        <button
          type="submit"
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 shrink-0 rounded-lg px-4 text-sm font-medium"
        >
          Search
        </button>
      </form>
      {hasRegisterFilters(filters) ? (
        <form action={base}>
          {pageSize ? <input type="hidden" name="pageSize" value={pageSize} /> : null}
          <button
            type="submit"
            className="border-border-strong hover:bg-surface-sunken min-h-11 rounded-lg border px-3 text-sm"
          >
            Clear filters
          </button>
        </form>
      ) : null}
    </div>
  );
}

function FilterSelect({
  name,
  label,
  value,
  options,
}: {
  name: string;
  label: string;
  value?: string;
  options: readonly { value: string; label: string }[];
}) {
  return (
    <label className="text-text-muted min-w-0 text-xs font-medium">
      {label}
      <select
        name={name}
        key={value ?? ""}
        defaultValue={value ?? ""}
        className={`${field} text-text mt-1 block`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}
