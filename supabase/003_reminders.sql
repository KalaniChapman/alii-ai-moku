-- Aliʻi Ai Moku: once an hour, ask the game server whether any reminders or takeovers are
-- due. Run once in the Supabase SQL Editor, after the game server has been published.
-- (Safe to run again. The request carries no key: it can only make the server do what's
-- already due, so it doesn't matter who sends it.)

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule('alii-reminders', '17 * * * *', $$
	select net.http_post(
		url := 'https://wjsynbaevahavdpywjnl.supabase.co/functions/v1/game',
		headers := '{"Content-Type": "application/json"}'::jsonb,
		body := '{"action": "tick"}'::jsonb,
		timeout_milliseconds := 20000
	);
$$);
