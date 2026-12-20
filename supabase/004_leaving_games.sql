-- Aliʻi Ai Moku: leaving and deleting online games, and choosing how the computer plays a
-- seat. Run once in the Supabase SQL Editor, after 003. (It is safe to run again.)

-- How the computer plays a seat: true to attack, false to be careful, null for the usual
alter table public.online_seats add column if not exists bold boolean;

create or replace function public.online_bold(p_id uuid, p_seat int, p_bold boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
	update public.online_seats set bold = p_bold where game = p_id and seat = p_seat;
	update public.online_games set version = version + 1 where id = p_id;
end; $$;

-- Take a player out of a game. If no other person is in it, or the host leaves before it has
-- started, the game is deleted. Otherwise the computer takes their seats (which can be
-- offered to someone else with a new invitation link), and a host hands on to the next player.
-- Returns 'deleted', 'left', or null if they aren't in the game.
create or replace function public.online_leave(p_id uuid, p_user uuid, p_bold boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare g public.online_games; v_next uuid;
begin
	select * into g from public.online_games where id = p_id for update;
	if g.id is null then return null; end if;
	if g.host is distinct from p_user and not exists (select 1 from public.online_seats where game = p_id and user_id = p_user) then return null; end if;
	select user_id into v_next from public.online_seats where game = p_id and user_id <> p_user order by seat limit 1;
	if v_next is null or (g.status = 'lobby' and g.host = p_user) then
		delete from public.online_games where id = p_id;
		return 'deleted';
	end if;
	update public.online_seats set user_id = null, bot = (g.status <> 'lobby'), bold = p_bold, email = null, invites = 0, notify = true, token = gen_random_uuid()
		where game = p_id and user_id = p_user;
	update public.online_games set version = version + 1, host = case when host = p_user then v_next else host end where id = p_id;
	return 'left';
end; $$;

-- As before, but whoever takes an invited seat starts afresh
create or replace function public.online_claim(p_token uuid, p_user uuid, p_name text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_game uuid;
begin
	update public.online_seats s set user_id = p_user, name = p_name, bot = false, bold = null, email = null
		from public.online_games g
		where s.token = p_token and s.user_id is null and g.id = s.game and g.status <> 'over'
		returning s.game into v_game;
	if v_game is null then return false; end if;
	update public.online_games set version = version + 1, updated_at = now() where id = v_game;
	return true;
end; $$;

-- As before, and whether each seat belongs to a person
create or replace function public.online_mine(p_user uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
	select coalesce(jsonb_agg(x order by x.updated_at desc), '[]'::jsonb) from (
		select g.id, g.title, g.status, g.round, g.turn, g.pending, g.updated_at, g.turn_at, g.host = p_user as hosting,
			(select jsonb_agg(jsonb_build_object('seat', s.seat, 'name', s.name, 'mine', coalesce(s.user_id = p_user, false), 'bot', s.bot, 'person', s.user_id is not null) order by s.seat)
				from public.online_seats s where s.game = g.id) as seats
		from public.online_games g
		where g.host = p_user or exists (select 1 from public.online_seats s where s.game = g.id and s.user_id = p_user)
		order by g.updated_at desc limit 100
	) x;
$$;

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

-- Let the website's interface see the new functions straight away
notify pgrst, 'reload schema';
