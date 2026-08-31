import { setDevRole } from "@/app/actions/dev-session";
import { ROLE_LABELS } from "@/lib/domain/capabilities";
import { VALID_ROLES } from "@/lib/session/viewer";
import type { UserRole } from "@/lib/domain/types";

/**
 * Development-only role switcher.
 *
 * Rendered as a plain form with a submit button rather than an auto-submitting
 * select, so it works without JavaScript and needs no client bundle.
 */
export function DevRoleSwitcher({ current }: { current: UserRole }) {
  return (
    <form action={setDevRole} className="flex items-center gap-2">
      <label htmlFor="dev-role" className="sr-only">
        View the app as
      </label>
      <select
        id="dev-role"
        name="role"
        defaultValue={current}
        className="border-border-strong bg-surface-raised text-text min-h-11 rounded-lg border px-2 text-xs"
      >
        {VALID_ROLES.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className="border-border-strong bg-surface-raised hover:bg-surface-sunken min-h-11 rounded-lg border px-3 text-xs font-medium"
      >
        Switch
      </button>
    </form>
  );
}
