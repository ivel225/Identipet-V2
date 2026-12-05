-- ---------------------------------------------------------------------------
-- Pet sex is Male or Female for every new or edited animal
-- ---------------------------------------------------------------------------
--
-- `unknown` stays in public.pet_sex. The animals already stored that way keep
-- it and are shown as "Not recorded"; nothing here rewrites or guesses a value.
--
-- The guard is in the table, not in the forms, so no write path can set the
-- value again: a direct statement, a website action, an audited RPC, or a
-- queued sync item from a phone. It refuses:
--   * an insert whose sex is missing or `unknown`;
--   * an update that CHANGES sex to missing or `unknown`.
-- An update that leaves an old `unknown` row's sex as it is (archive, photo,
-- tag, name, breed, ...) is still allowed.
--
-- The column default is dropped, so a missing sex is an error rather than a
-- silent `unknown`.
--
-- check_violation is the error the sync functions already catch and turn into
-- a per-item `rejected` row (reason_code `invalid_payload`), so one animal
-- with no valid sex does not abort the rest of its batch.

alter table public.pets alter column sex drop default;

create or replace function public.require_pet_sex_choice()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  if new.sex is null or new.sex = 'unknown' then
    if tg_op = 'INSERT' or new.sex is distinct from old.sex then
      raise exception 'Choose Male or Female.' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end;
$fn$;

drop trigger if exists pets_require_sex_choice on public.pets;
create trigger pets_require_sex_choice
  before insert or update on public.pets
  for each row execute function public.require_pet_sex_choice();
