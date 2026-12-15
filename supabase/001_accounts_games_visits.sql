-- Aliʻi Ai Moku: game records, visit counts and the usage report.
-- Run once in the Supabase SQL Editor (Dashboard → SQL Editor → New query → paste → Run).
--
-- Accounts themselves are Supabase Auth's (auth.users): an email address, and when the
-- account was made and last signed in. Nothing else about players is stored.
--
-- Every table has row-level security on. A signed-in player can add and update only
-- their own game records, and read only those. Anyone may add a visit (a time and
-- whether they were signed in, nothing else), and no one can read visits directly.
-- Only accounts listed in admins can see the usage report.

-- ---------- who may see the usage report ----------

create table public.admins (
	user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.admins enable row level security;
-- no policies: the table is reachable only through the functions below

-- ---------- visits: a count, nothing more ----------

create table public.visits (
	id bigint generated always as identity primary key,
	at timestamptz not null default now(),
	signed_in boolean not null default false
);
alter table public.visits enable row level security;

create policy "anyone can record a visit, at the present time"
	on public.visits for insert to anon, authenticated
	with check (at between now() - interval '1 minute' and now() + interval '1 minute');

-- ---------- games: one row per game, kept up to date by the host's browser ----------

create table public.games (
	id uuid primary key,
	host uuid default auth.uid() references auth.users (id) on delete set null,
	started_at timestamptz not null default now(),
	updated_at timestamptz not null default now(),
	ended_at timestamptz,
	players smallint not null check (players between 2 and 7),
	deal text not null check (deal in ('random', 'ranked')),
	placement text not null check (placement in ('players', 'random')),
	hotseat_privacy boolean not null,
	rounds smallint not null default 0 check (rounds between 0 and 1000),
	outcome text check (outcome in ('won', 'no-winner'))
);
alter table public.games enable row level security;

create policy "hosts record their own games"
	on public.games for insert to authenticated
	with check (host = auth.uid());

create policy "hosts update their own games"
	on public.games for update to authenticated
	using (host = auth.uid())
	with check (host = auth.uid());

create policy "hosts see their own games"
	on public.games for select to authenticated
	using (host = auth.uid());

-- ---------- access for the website ----------
-- Supabase projects made since 30 May 2026 don't open new tables to the website by
-- default, so each needs a grant. The policies above still decide which rows.

grant insert on public.visits to anon, authenticated;
grant select, insert, update on public.games to authenticated;

-- ---------- functions ----------

-- Is the signed-in account an admin? (shows the usage link in the game)
create function public.is_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
	select exists (select 1 from public.admins where user_id = auth.uid());
$$;

-- The usage report: accounts, games and visits by day. Admins only.
create function public.usage_report()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
	if not public.is_admin() then
		raise exception 'not allowed';
	end if;
	return jsonb_build_object(
		'users', (
			select coalesce(jsonb_agg(u order by u.created desc), '[]'::jsonb) from (
				select au.email, au.created_at as created, au.last_sign_in_at as last_sign_in,
					(select count(*) from public.games g where g.host = au.id) as games
				from auth.users au
			) u
		),
		'games', (
			select coalesce(jsonb_agg(g order by g.started_at desc), '[]'::jsonb) from (
				select g.started_at, g.updated_at, g.ended_at, g.players, g.deal, g.placement,
					g.hotseat_privacy, g.rounds, g.outcome, au.email as host
				from public.games g left join auth.users au on au.id = g.host
				order by g.started_at desc
				limit 300
			) g
		),
		'visits', (
			select coalesce(jsonb_agg(v order by v.day desc), '[]'::jsonb) from (
				select (date_trunc('day', at))::date as day, count(*) as visits,
					count(*) filter (where signed_in) as signed_in
				from public.visits
				where at > now() - interval '90 days'
				group by 1
			) v
		)
	);
end;
$$;

-- A player deletes their own account. Their game records stay, without a host.
create function public.delete_my_account()
returns void
language sql security definer set search_path = ''
as $$
	delete from auth.users where id = auth.uid();
$$;

-- Supabase lets everyone run new functions by default: limit these to signed-in players
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.usage_report() from public, anon;
revoke execute on function public.delete_my_account() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.usage_report() to authenticated;
grant execute on function public.delete_my_account() to authenticated;

-- ---------- after signing in to the game for the first time ----------
-- Make yourself the admin, with your own email address in place of the example:
--
--   insert into public.admins (user_id)
--   select id from auth.users where email = 'you@example.com';
