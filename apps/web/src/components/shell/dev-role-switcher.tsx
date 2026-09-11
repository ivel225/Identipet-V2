import { setDevRole } from "@/app/actions/dev-session";
import { ROLE_LABELS } from "@identipet/domain";
import { VALID_ROLES } from "@/lib/session/viewer";
import type { UserRole } from "@identipet/domain";

/**
 * Development-only role switcher, in the development-session banner.
 *
 * Rendered as a plain form with a submit button rather than an auto-submitting
 * select, so it works without JavaScript and needs no client bundle. Full
 * touch height on a phone, compact beside the banner text on a desktop.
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
        className="border-border-strong bg-surface-raised text-text min-h-11 flex-1 rounded-lg border px-2.5 text-xs sm:flex-none lg:min-h-9"
      >
        {VALID_ROLES.map((role) => (
          <option key={role} value={role}>
            {ROLE_LABELS[role]}
          </option>
        ))}
      </select>
      <button
        type="submit"
        className="border-border-strong bg-surface-raised hover:bg-surface-sunken min-h-11 rounded-lg border px-3.5 text-xs font-medium lg:min-h-9"
      >
        Switch
      </button>
    </form>
  );
}
