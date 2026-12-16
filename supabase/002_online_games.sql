-- Aliʻi Ai Moku: online games. Run once in the Supabase SQL Editor, after 001.
-- (It is safe to run again: it replaces the functions and leaves existing games alone.)
--
-- The website can't read or write any of this directly, not even a player's own game:
-- each game holds everyone's secret orders. Only the game server (the "game" Edge Function)
-- can, through the functions below, and it sends each player only what they may see.

-- ---------- tables ----------

create table if not exists public.online_games (
	id uuid primary key default gen_random_uuid(),
	host uuid references auth.users (id) on delete set null,
	title text not null,
	status text not null default 'lobby' check (status in ('lobby', 'playing', 'over')),
	settings jsonb not null,
	state jsonb,                     -- the whole game, once started
	version int not null default 1,  -- goes up with every change
	round int not null default 0,
	turn text,                       -- the turn being waited on, e.g. 2:kauwela
	pending int[] not null default '{}', -- the seats being waited on
	replays int not null default 0,  -- how many resolutions there have been
	watch_key uuid not null default gen_random_uuid(), -- in the view-only link
	remind_days int,                 -- email those being waited on after this many days
	takeover_days int,               -- the computer plays for them after this many
	turn_at timestamptz,             -- when this turn began
	reminded_at timestamptz,
	created_at timestamptz not null default now(),
	updated_at timestamptz not null default now()
);

create table if not exists public.online_seats (
	game uuid not null references public.online_games (id) on delete cascade,
	seat int not null,
	name text not null,
	colour text not null,
	user_id uuid references auth.users (id) on delete set null,
	bot boolean not null default false,    -- the computer is playing this seat
	email text,                            -- where an invitation was sent; removed once it's accepted or the game ends
	token uuid not null default gen_random_uuid(), -- in the invitation link
	invites int not null default 0,
	notify boolean not null default true,
	primary key (game, seat)
);
create index if not exists online_seats_user on public.online_seats (user_id);
create unique index if not exists online_seats_token on public.online_seats (token);

-- The latest resolutions, for playing back
create table if not exists public.online_replays (
	game uuid not null references public.online_games (id) on delete cascade,
	n int not null,
	replay jsonb not null,
	primary key (game, n)
);

-- When each host's invitation emails went out, to limit them to 30 a day
create table if not exists public.online_invites (
	host uuid not null references auth.users (id) on delete cascade,
	at timestamptz not null default now()
);

alter table public.online_invites enable row level security;
alter table public.online_games enable row level security;
alter table public.online_seats enable row level security;
alter table public.online_replays enable row level security;
revoke all on public.online_games, public.online_seats, public.online_replays, public.online_invites from public, anon, authenticated;

-- ---------- functions for the game server ----------

create or replace function public.online_create(p_host uuid, p_title text, p_settings jsonb, p_remind int, p_takeover int, p_seats jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
	if (select count(*) from public.online_games where host = p_host and status <> 'over') >= 20 then
		raise exception 'You have 20 unfinished online games, which is the most one person can host.';
	end if;
	insert into public.online_games (host, title, settings, remind_days, takeover_days)
		values (p_host, p_title, p_settings, p_remind, p_takeover) returning id into v_id;
	insert into public.online_seats (game, seat, name, colour, user_id, bot, email)
		select v_id, (s.ord - 1)::int, s.v ->> 'name', s.v ->> 'colour',
			case when s.v ->> 'kind' = 'me' then p_host end, s.v ->> 'kind' = 'computer', s.v ->> 'email'
		from jsonb_array_elements(p_seats) with ordinality as s (v, ord);
	return v_id;
end; $$;

create or replace function public.online_get(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
	select to_jsonb(g) || jsonb_build_object('seats',
		(select jsonb_agg(to_jsonb(s) order by s.seat) from public.online_seats s where s.game = g.id))
	from public.online_games g where g.id = p_id;
$$;

-- Just enough to see whether anything has changed
create or replace function public.online_version(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
	select jsonb_build_object('version', g.version, 'watch_key', g.watch_key,
		'users', (select jsonb_agg(s.user_id) from public.online_seats s where s.game = g.id))
	from public.online_games g where g.id = p_id;
$$;

create or replace function public.online_by_token(p_token uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
	select jsonb_build_object('game', g.id, 'title', g.title, 'status', g.status, 'seat', s.seat, 'name', s.name,
		'user_id', s.user_id, 'bot', s.bot,
		'players', (select jsonb_agg(x.name order by x.seat) from public.online_seats x where x.game = g.id))
	from public.online_seats s join public.online_games g on g.id = s.game where s.token = p_token;
$$;

-- Take an invited seat. One statement, so two people with the same link can't both have it.
create or replace function public.online_claim(p_token uuid, p_user uuid, p_name text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_game uuid;
begin
	update public.online_seats s set user_id = p_user, name = p_name, bot = false, email = null
		from public.online_games g
		where s.token = p_token and s.user_id is null and g.id = s.game and g.status <> 'over'
		returning s.game into v_game;
	if v_game is null then return false; end if;
	update public.online_games set version = version + 1, updated_at = now() where id = v_game;
	return true;
end; $$;

-- Change one seat: whether the computer plays it, whether to send turn emails, the invitation's address
create or replace function public.online_seat(p_id uuid, p_seat int, p_bot boolean default null, p_notify boolean default null, p_email text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
	update public.online_seats set bot = coalesce(p_bot, bot), notify = coalesce(p_notify, notify),
		email = coalesce(p_email, email), invites = invites + case when p_email is null then 0 else 1 end
		where game = p_id and seat = p_seat;
	update public.online_games set version = version + 1 where id = p_id;
end; $$;

-- Save the game after orders come in, but only if no one else has changed it since it was read
create or replace function public.online_save(p_id uuid, p_version int, p_state jsonb, p_status text, p_round int, p_turn text, p_pending int[], p_replays jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_last int;
begin
	update public.online_games set
		state = p_state, status = p_status, round = p_round, pending = p_pending, version = version + 1, updated_at = now(),
		turn_at = case when turn is distinct from p_turn then now() else turn_at end,
		reminded_at = case when turn is distinct from p_turn then null else reminded_at end,
		turn = p_turn, replays = replays + jsonb_array_length(p_replays)
		where id = p_id and version = p_version
		returning replays into v_last;
	if v_last is null then return false; end if;
	insert into public.online_replays (game, n, replay)
		select p_id, (v_last - jsonb_array_length(p_replays) + r.ord)::int, r.v
		from jsonb_array_elements(p_replays) with ordinality as r (v, ord);
	delete from public.online_replays where game = p_id and n <= v_last - 12; -- keep the last 12
	if p_status = 'over' then update public.online_seats set email = null where game = p_id; end if;
	return true;
end; $$;

create or replace function public.online_replays_from(p_id uuid, p_from int)
returns jsonb language sql stable security definer set search_path = '' as $$
	select coalesce(jsonb_agg(jsonb_build_object('n', r.n, 'replay', r.replay) order by r.n), '[]'::jsonb)
	from public.online_replays r where r.game = p_id and r.n >= p_from;
$$;

create or replace function public.online_mine(p_user uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
	select coalesce(jsonb_agg(x order by x.updated_at desc), '[]'::jsonb) from (
		select g.id, g.title, g.status, g.round, g.turn, g.pending, g.updated_at, g.turn_at, g.host = p_user as hosting,
			(select jsonb_agg(jsonb_build_object('seat', s.seat, 'name', s.name, 'mine', coalesce(s.user_id = p_user, false), 'bot', s.bot) order by s.seat)
				from public.online_seats s where s.game = g.id) as seats
		from public.online_games g
		where g.host = p_user or exists (select 1 from public.online_seats s where s.game = g.id and s.user_id = p_user)
		order by g.updated_at desc limit 100
	) x;
$$;

-- Count some invitation emails against the host's daily limit. False, and none counted, if it would go over.
create or replace function public.online_may_invite(p_host uuid, p_n int)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
	delete from public.online_invites where at < now() - interval '1 day';
	if (select count(*) from public.online_invites where host = p_host) + p_n > 30 then return false; end if;
	insert into public.online_invites (host) select p_host from generate_series(1, p_n);
	return true;
end; $$;

-- Cancel a game that hasn't started
create or replace function public.online_cancel(p_id uuid, p_host uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
	delete from public.online_games where id = p_id and host = p_host and status = 'lobby';
	return found;
end; $$;

create or replace function public.online_emails(p_users uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
	select coalesce(jsonb_object_agg(u.id, u.email), '{}'::jsonb) from auth.users u where u.id = any (p_users);
$$;

-- Games needing attention: a reminder due, a takeover due, or a player whose account is gone.
-- Also clears away games that were never started (and the addresses invited to them) after 60 days.
create or replace function public.online_due()
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
	delete from public.online_games where status = 'lobby' and created_at < now() - interval '60 days';
	return (select coalesce(jsonb_agg(d), '[]'::jsonb) from (
		select g.id,
			g.takeover_days is not null and g.turn_at < now() - make_interval(days => g.takeover_days) as takeover,
			g.remind_days is not null and g.reminded_at is null and g.turn_at < now() - make_interval(days => g.remind_days) as remind
		from public.online_games g
		where g.status = 'playing' and exists (
			select 1 from public.online_seats s where s.game = g.id and s.seat = any (g.pending) and not s.bot
				and (s.user_id is null
					or g.turn_at < now() - make_interval(days => g.takeover_days)
					or g.reminded_at is null and g.turn_at < now() - make_interval(days => g.remind_days)))
		order by g.turn_at limit 10
	) d);
end; $$;

-- Note that reminders are going out for this turn. True only for the first to ask, so they go once.
create or replace function public.online_reminded(p_id uuid, p_turn text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
	update public.online_games set reminded_at = now() where id = p_id and turn = p_turn and reminded_at is null;
	return found;
end; $$;

-- Only the game server may run these
do $$
declare f record;
begin
	for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
		where n.nspname = 'public' and p.proname like 'online\_%'
	loop
		execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
		execute format('grant execute on function %s to service_role', f.sig);
	end loop;
end $$;

-- ---------- the usage report, with online games added ----------

create or replace function public.usage_report()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
	if not public.is_admin() then
		raise exception 'not allowed';
	end if;
	return jsonb_build_object(
		'users', (
			select coalesce(jsonb_agg(u order by u.created desc), '[]'::jsonb) from (
				select au.email, au.created_at as created, au.last_sign_in_at as last_sign_in,
					(select count(*) from public.games g where g.host = au.id)
						+ (select count(*) from public.online_games g where g.host = au.id) as games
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
		'online', (
			select coalesce(jsonb_agg(o order by o.created_at desc), '[]'::jsonb) from (
				select g.created_at, g.updated_at, g.status, g.round, au.email as host,
					(select count(*) from public.online_seats s where s.game = g.id) as players,
					(select count(*) from public.online_seats s where s.game = g.id and s.bot) as computers
				from public.online_games g left join auth.users au on au.id = g.host
				order by g.created_at desc
				limit 300
			) o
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
end; $$;

revoke execute on function public.usage_report() from public, anon;
grant execute on function public.usage_report() to authenticated;
