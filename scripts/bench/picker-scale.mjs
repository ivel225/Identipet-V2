// LOCAL ONLY: creates its own network-isolated disposable PostgreSQL container.
// No URL is accepted; it never connects to a supplied or running database.
// Run from any directory: node scripts/bench/picker-scale.mjs
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

if (process.argv.length !== 2) throw new Error("No URL or arguments accepted; local Docker only.");
const name = `identipet-picker-bench-${process.pid}-${Date.now()}`;
const image = "public.ecr.aws/supabase/postgres:17.6.1.166";
const run = (args, input) => {
  const r = spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`docker ${args[0]} failed: ${r.stderr || r.error}`);
  return r.stdout;
};
const sql = (text) =>
  run(
    ["exec", "-i", name, "psql", "-U", "postgres", "-d", "postgres", "-X", "-v", "ON_ERROR_STOP=1"],
    text,
  );
const seed = `
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;
create table public.owners (id uuid primary key, full_name text not null, contact_number text, address_line text, barangay_id int, created_at timestamptz not null, archived_at timestamptz);
create table public.pets (id uuid primary key, owner_id uuid not null references owners, name text not null, breed text, color text, distinguishing_marks text, created_at timestamptz not null, archived_at timestamptz);
create index owners_barangay_idx on owners(barangay_id) where archived_at is null;
create index owners_full_name_trgm_idx on owners using gin(full_name extensions.gin_trgm_ops);
create index pets_owner_idx on pets(owner_id) where archived_at is null;
create index pets_name_trgm_idx on pets using gin(name extensions.gin_trgm_ops);
insert into owners select md5('owner'||g)::uuid, (array['Maria','Jose','Juan','Ana','Marlon','Liza','Pedro','Carmen','Grace','Ramon'])[1+(g%10)]||' '||(array['Santos','Reyes','Cruz','Garcia','Dela Cruz','Ramos','Torres','Flores'])[1+((g/10)%8)]||' '||g, '09'||lpad(g::text,9,'0'), (g%500+1)::text||' Mabini Street', 1+(g%80), now()-(g||' minutes')::interval, case when g%50=0 then now() else null end from generate_series(1,50000) g;
insert into pets select md5('pet'||g)::uuid, md5('owner'||(1+((g-1)%50000)))::uuid, (array['Max','Juno','Maya','Buddy','Coco','Luna','Charlie','Marley','Rocky','Mimi'])[1+(g%10)]||' '||g, (array['Mixed breed','Aspen','Beagle','Poodle','Shih Tzu'])[1+(g%5)], (array['Brown','Black','White','Golden'])[1+(g%4)], case when g%5=0 then 'White patch' else null end, now()-(g||' minutes')::interval, case when g%50=0 then now() else null end from generate_series(1,100000) g;
analyze owners; analyze pets;
`;
const migration =
  readFileSync(
    new URL("../../supabase/proposals/20261204000068_picker_search_indexes.sql", import.meta.url),
    "utf8",
  ) + "\nanalyze owners; analyze pets;\n";
function query(entity, term, count) {
  const owner = entity === "owners";
  const columns = owner
    ? ["full_name", "contact_number", "address_line"]
    : ["name", "breed", "color", "distinguishing_marks"];
  const predicate = term
    ? ` and (${columns.map((c) => `${c} ilike '%${term}%'`).join(" or ")})`
    : "";
  return `select ${count ? "count(*)" : "*"} from public.${entity} where archived_at is null${predicate}${count ? "" : ` order by ${term ? (owner ? "full_name" : "name") : "created_at desc"}, id limit 10`}`;
}
function benchmark(phase) {
  const cases = [];
  for (const entity of ["owners", "pets"])
    for (const [label, term] of [
      ["recent", ""],
      ["j", "j"],
      ["mar", "mar"],
      ["no_match", "zzzz"],
    ])
      for (const type of ["page", "count"])
        cases.push({ entity, label, type, q: query(entity, term, type === "count") });
  let code = `create temp table times (entity text, term text, kind text, ms double precision);\n`;
  for (const c of cases)
    code += `do $bench$ declare t timestamptz; i int; begin for i in 1..32 loop t := clock_timestamp(); execute $query$${c.q}$query$; if i > 2 then insert into times values ('${c.entity}','${c.label}','${c.type}',extract(epoch from clock_timestamp()-t)*1000); end if; end loop; end $bench$;\n`;
  code += `select '${phase}' as phase, entity,term,kind,round(percentile_cont(0.5) within group(order by ms)::numeric,3) as p50_ms,round(percentile_cont(0.95) within group(order by ms)::numeric,3) as p95_ms,count(*) as n from times group by entity,term,kind order by entity,term,kind;\n`;
  for (const entity of ["owners", "pets"])
    for (const term of ["", "j", "mar", "zzzz"])
      for (const count of [false, true])
        code += `\n\\echo EXPLAIN ${phase} ${entity} ${term || "recent"} ${count ? "count" : "page"}\nexplain (analyze,buffers) ${query(entity, term, count)};\n`;
  console.log(sql(code));
}
let started = false;
try {
  run([
    "run",
    "--rm",
    "-d",
    "--network",
    "none",
    "--name",
    name,
    "-e",
    "POSTGRES_PASSWORD=local-benchmark-only",
    image,
  ]);
  started = true;
  for (let i = 0; i < 60; i++) {
    const logs = spawnSync("docker", ["logs", name], { encoding: "utf8" });
    const ready = spawnSync("docker", ["exec", name, "pg_isready", "-U", "postgres"], {
      encoding: "utf8",
    });
    if (
      ready.status === 0 &&
      (logs.stdout + logs.stderr).includes("PostgreSQL init process complete")
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
    if (i === 59) throw new Error("Local container did not become ready");
  }
  console.log("LOCAL ONLY: synthetic simplified schema; 50000 owners, 100000 pets, 80 barangays.");
  console.log(sql(seed));
  benchmark("before");
  console.log(sql(migration));
  benchmark("after");
} finally {
  if (started) run(["stop", name]);
}
