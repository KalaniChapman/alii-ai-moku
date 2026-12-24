# Ali'i Ai Moku — Online Edition: Development Plan

Last updated: 21 December 2026 (rev. 43)

## Goal

A browser game friends can play online. Players get an email when it's their turn,
open a link, submit their orders, and can watch the board at any time.

## Decisions so far

| Decision | Choice | Why |
|---|---|---|
| Technology | TypeScript web app; Godot no longer used | The map is already SVG paths. One rules engine runs in the browser (previews) and on the server (validation, resolution). Light to load on phones. Fully testable with automated tests. |
| Core loop | Setup, then repeated rounds of **Kauwela** (action, closing with consolidation) and **Makahiki** (mana, income, hiring and placement) | Matches the season design used in `aam-v-2`. Consolidation is the end of the Kauwela, run as its own step once everyone's orders have resolved, so players order those moves themselves (revised 10 Dec). |
| Order timing | Players submit **simultaneously** wherever possible: setup, Kauwela plans, Makahiki hiring and placement | With email-paced play, every sequential step costs a round trip. The 4.2 rules already allow simultaneous setup and placement. |
| Mid-combat decisions | **Standing orders** set while planning (free attack, hold or withdraw when invaded, where to withdraw to, stance at sea, single-combat policy) | Battles resolve without waiting on replies. |
| Randomness | Seeded RNG stored in the game state | Results are reproducible, the server is authoritative, and disputed results can be replayed. |
| Rules source | 4.2 rules document, plus your adjustments as you make them | |
| Moku control | A moku stays with the last player to occupy it, even when left empty, until an enemy enters | Confirmed 8 Dec. Allows all-in attacks that leave home undefended. |
| Final movement / consolidation | Moved to Makahiki: after Kauwela, every player may move units one moku into their own or an empty moku (taking it), and give each waʻa one action or sail it one sea zone (not both). Submitted together; waʻa actions then land moves, in priority order; no fighting. Plays back like Kauwela. | Revised 9 Dec; sailing added 21 Dec, since land moves take longer than that in the real world. No launching or sailing into a sea zone where another player has waʻa, even empty ones; if someone gets there first, the move is blocked, as on land. Happens before incomes are counted. Scuttling waʻa is a Kauwela planning order (below). |
| Consolidation targets | Your own moku, unclaimed moku, or an enemy's moku with no units in it, as the board stood when orders were given. A moku that still had defenders can't be ordered into, even if they leave in the same consolidation. | Decided 10 Dec: fog of war; simultaneous orders kept for email play. |
| Step order | Each step: one action for every waʻa, then one moku for every land move (players in priority order within each) | Revised 9 Dec. Naval keeps a slight initiative, but land attacks happen in step 1, so later landings may find things changed ashore. |
| Attacks | Each unit may start one attack per Kauwela; with its aliʻi's force or fleet, the aliʻi's number (2 at mana 5, 3 at mana 10). Marching into an enemy-held moku, landing in one, and engaging enemy waʻa at sea all count. Defending never counts (the free attack on a landing included). Counted per unit: units that attacked with the aliʻi and then leave it have none left. Units out of attacks can still move; a fleet out of attacks won't start a battle at sea. | Decided 12 Dec. |
| Moving on | Units may board after marching, and march on after landing (any force, using its land moves: 1, or the aliʻi's). A landing is not a march. | Decided 12 Dec, replacing "units can't both sail and march". |
| The aliʻi's fleet | The waʻa that are with the aliʻi, step by step: one that begins a step where the aliʻi is (same sea zone, or beached in the same moku) and then stays, or goes where the aliʻi goes in that step. Only those steps may use the aliʻi's range (2 × its moves) and actions, and units landing make a further attack only where the aliʻi lands in the same step. Waʻa can join part-way and lose the bonuses on parting; what they've used counts throughout. The orders window offers "Go with the aliʻi's waʻa", which copies its voyage. | Corrected 21 Dec to what was always intended. From 12 Dec, a waʻa that met the aliʻi's waʻa once kept the bonuses until the Kauwela ended. |
| Aliʻi command | Moves and attacks are separate counts, and every attack is also a move. Land moves 1 / 2 at mana 3 / 3 at mana 8; fleet sea range 2 / 4 / 6 (same thresholds); waʻa actions 3 / 5 / 7 (same thresholds: 2 more per move level, for waʻa with the aliʻi, checked step by step); attacks 1 / 2 at mana 5 / 3 at mana 10, counted over land and sea together. A landing uses a waʻa action and no land move (and an attack if the shore is enemy-held). A battle at sea costs no action: the sea move or launch that brought the waʻa there pays for it. A fleet that stays put and chooses to fight an arriving enemy pays only the attack ("defending aggressively"). | Decided 12 Dec. Rulebook should show all four columns in one table with an example, so players don't add moves and attacks together. |
| Submitting | A review dialog lists the orders and everything left without orders. Orders can be withdrawn and edited until the last player submits. | Requested 9 Dec. |
| Combat defaults | Landings: free attack. At sea: engage. | Confirmed 9 Dec; break-off and aliʻi-retreat orders removed 15 Dec. |
| No retreat mid-battle | Once a battle begins there is no retreating, breaking off or fleeing: land battles are fought until one side is gone; sea battles last up to 3 rounds. Defenders may still withdraw ahead of a landing (whole force, no battle, no cost), a fleet may still avoid a sea battle before it starts (50%), and defenders still withdraw after honouring a lost duel. The +1 (enemy fled from your aliʻi) and −2 (your aliʻi retreated) mana events are gone. | Decided 15 Dec: simulations showed break-off triggered too late to save units (≈0.1–0.3 saved, 0.4–1.4 fewer enemy kills); all-or-nothing battles are simpler and fit the setting. |
| Watching results | Kauwela and Makahiki play back one move at a time (or whole steps, by toggle), pieces sliding between positions. The map zooms in on every move, by land or sea, gliding straight from one to the next, and returns to the whole board at the end (18 Dec). Battles: a battle box plays the fight phase by phase: unit tiles for each side, every die shown, hits lit, casualties struck out, with a dice log; the outcome stays hidden until the box closes. Pause, step, speed, skip, replay. | Requested 9 Dec. Battle box modelled on the Shogun calculator's play-by-play. |
| Combat chart | Revised chart (9 Dec), replacing 4.2's: Ihe 8+, Maʻa 7+, Pīkoi trip 8+ then kill 5+, Pololū 9+, Koa 7+, Lua 6+, aliʻi 6+ (7+ missile in round 1), on a d12. At sea: each value +1, one shot a round, a hit kills; pīkoi don't trip at sea. | The 4.2 document's naval percentages are retired. |
| Beaching on an enemy-held shore | A landing in force: everyone aboard comes ashore and fights (free attack applies). An empty waʻa won't beach there unless the shore is clear of enemy units by the time its beach order comes up (waʻa act before marches within a step, so a march must clear it in an earlier step); the order isn't retried. None in Makahiki. | Confirmed 9 Dec: any landing in enemy territory is an invasion. |
| Beaching puts everyone ashore | On a friendly, unclaimed or undefended shore, beaching lands everyone aboard as part of the same action, and the moku is taken. No one stays aboard a beached waʻa: units told to board one that then doesn't launch stay ashore. An empty waʻa takes nothing. Units that land this way can march on in the Kauwela (not in consolidation). Boarding while beached is free and part of launching: the Launch button asks who to take; boarding from the sea zone stays one action. | Decided 17 Dec (first seen in the 2v2: a loaded waʻa beached at unclaimed Niʻihau without taking it). Games begun earlier are corrected when opened. |
| Giving orders | Clicking a moku or a waʻa opens its orders window at the lower left; the map stays live. Units move between two boxes (staying / moving, ashore / aboard) with a click. Places they can go are highlighted, and clicking one gives the order straight away; a shore asks whether to beach, put some ashore or take units aboard. Units picked in a moku board a waʻa when it's clicked. "Done" keeps the orders, "Undo all" puts them back as they were when the window opened. New orders light up and fade in the list. Defence settings stay in the moku's window, folded away. | Decided 17 Dec, after a playtester couldn't get units into a waʻa (clicking the waʻa dropped the units already picked). |
| Opening screen | A main menu over a full-window picture: Continue, New game, Online games, Load a saved game, Rules; privacy, usage and sign-out below. Links to a game or an invitation skip it. The side panel keeps "main menu", "rules" and "save to file". The picture is Herb Kawainui Kāne's *Battle at Nuʻuanu Pali* (detail) in Kalani's own copy; it is left out of the public repository (`.gitignore`) until its use is licensed, and the screen shows the game's map without it. | Requested 20 Dec. |
| Rules document | Version 5.1: `public/rules.html`, opened from the menu, with pictures taken from the game and worked examples with arrows, played through the real engine (`tools/rules_stills.py`) and a PDF made from it (`tools/build_rules_pdf.py`). A test checks its numbers against the engine's. | Requested 20 Dec, replacing the 5.0 PDF. |
| Capturing waʻa | Entering a moku no one is defending captures any enemy waʻa beached there (by march, landing or consolidation), with the usual mana. A waʻa captured at sea goes on with the waʻa that took it for the rest of the Kauwela: the one that had just arrived, or else the winner's waʻa with the most units aboard. Captured waʻa take no orders until the next Kauwela. | Decided 20 Dec. Before, waʻa in an undefended moku stayed the enemy's, and waʻa captured at sea stayed in the zone where they were taken. |
| Makaʻāinana | The commoners hold a moku for its last player when all that player's units leave, and sail waʻa that have no units aboard. They never fight. A fleet with no units on any of its waʻa is captured outright by any enemy fleet with units that meets it: no roll, no slipping away, no attack used, whatever either side's stance. Two such fleets always pass by. After a sea battle the winner captures all the loser's waʻa. | Decided 21 Dec, replacing the 4+ capture roll and the spare unit to crew a prize. Before, two empty waʻa "fought", and empty ones could accept battle under their owner's "engage" stance. |
| Fleets and joint landings | A stack's window offers "Give orders to all together": the waʻa launch together (the units going aboard shared out, the aliʻi first), sail and beach together; each can still be opened alone. Orders are still kept per waʻa, so the server is unchanged. In resolution, a player's landings on the same enemy-held shore in the same step (from any sea zone) wait until that player's other waʻa have acted in the step, then come ashore as one force in one battle, with one free attack. The battle is reported as coming from the sea zone most of them came from. Planned-attack odds count all of them. | Requested 21 Dec. Before, each waʻa fought its own battle. |
| Waʻa stacks | A player's waʻa in one place are drawn as one picture: a white disc counts the waʻa, the number at the lower right the units aboard. Pointing lists each by name with its units; clicking a stack asks which. No two waʻa share a name. | Requested 21 Dec. |
| Sea routes | Planned voyages and replays go round islands (`src/ui/seaPath.ts`: shortest way over water, through the zones ordered). | Requested 21 Dec. |
| The recap | "Watch the story so far" and "Watch the whole game": the board at the end of each season, pausing on turning points, with charts of moku held and mana. The history is kept in the game (`src/engine/history.ts`, about 1 KB a season, public facts only). For games begun earlier, who held what, and everyone's mana, are worked back from the log, without unit positions. | Requested 21 Dec. |
| My games | One list of online games and those in this browser, with finished ones apart. A finished game isn't reopened on returning to the site. Any game can be deleted; one with other people in it is left instead, and the computer takes the seat. | Requested 21 Dec. Needs `supabase/004_leaving_games.sql`. |
| Which bot stands in | Chosen when leaving or handing over a seat; the host sets the usual one when creating a game, and can change any computer seat later: carefully (holds and defends) or to win (attacks). | Requested 21 Dec. |
| Scuttling wa'a | A planning order: destroy one of your own beached wa'a | Confirmed 8 Dec. Rare, but lets a defender keep wa'a out of an attacker's hands. |
| Landing free attack | A full round for the defenders (missile and melee). An aliʻi in it shoots in the free attack and again in the first normal round. | Confirmed 10 Dec. Landing against a prepared defender needs numbers (roughly 1.5× for even odds). |
| Lua | Improve by round on land: 6+, 5+, 4+, 3+ | Confirmed 10 Dec: rare, late-game units; represents training and stamina. |
| Mana events | As the 4.2 table. Net battles won or lost count across all forces, not only where the aliʻi is. A sea battle that ends after 3 rounds with both sides afloat is inconclusive: no battle won or lost. (Before 15 Dec: breaking off was inconclusive and a defender retreating mid-battle lost.) Taking an empty moku is not a battle. (Older printed wording, "net moku captured/lost in battle", meant the same: battles across all forces.) Major island = every moku on Kauaʻi, Oʻahu, Maui (Maui only) or Hawaiʻi. | Confirmed 10 Dec. |
| Mana levels | Every level reached for the first time brings its gift, including skipped levels. Income bonus every round at the level. No floor: mana can go below 0, with no bonus at 0 or below and no penalty for the level itself. | Confirmed 10 Dec. |
| Mana drops | A net drop applies one row only (a drop of 5 uses the −5 row); beyond −10 uses −10. Deserters are random units other than the aliʻi, and leave the board. The −4 row is −2 puaʻa and a 50% chance one unit deserts. | Confirmed 10 Dec. |
| A new aliʻi | When the aliʻi dies (battle or assassination), that round's mana still counts: its drop row applies and the income uses it, but there are no level gifts that round. Mana resets to 0 when the successor takes command, and the new aliʻi earns the level gifts again. | Decided 10 Dec: armies follow someone worthy; the new aliʻi doesn't inherit the old one's stains. |
| Promotion | The player's choice, made with their Makahiki hiring: any lua, maʻa or koa, anywhere, whatever its strength; or wait one round while the new aliʻi "needs more training" (once only). The successor takes command at the end of the Makahiki. A leaderless player who later hires such a unit can promote it the Makahiki after, if it survives. | Revised 10 Dec: the strongest force may be beside a giant enemy army; forced promotion would hand the next kill to whoever is nearest. |
| No one to promote | Only when the player has no unit able to take over. Each moku with the player's troops that borders the killer's forces on land, and borders none of the player's other moku, joins the killer on 50%. Checked once, all at the same time, at the very end of the Kauwela, after every order has played out (news travelled slowly). Units at sea don't count. One-moku islands (Niʻihau, Kahoʻolawe) never defect. After an assassination everyone stays loyal. | Decided 10 Dec. |
| Lua training ground | Placed by the player in one of their moku when level 7 is reached. One lua appears there each Makahiki, starting the next round. Dismantled by a drop of 3; destroyed if an enemy takes the moku. Climbing back to level 7 brings it back. | Decided 10 Dec. |
| Hiring | Puaʻa are spent exactly (a pīkoi instead of a pololū settles an odd puaʻa). A single puaʻa can't be spent: the aliʻi eats the pig. | Decided 10 Dec. |
| Placement | Simultaneous. New units (hired and gifts) go one per moku before any moku gets a second (checked exactly since 20 Dec: before, 4 units in 3 moku could go 2, 2 and none); waʻa on any beach of the player's moku: click the moku, then (if it has more than one beach) the sea zone of the beach wanted. | Confirmed 10 Dec; two-step waʻa placement 14 Dec. |
| Victory | 24 of the 31 moku (Niʻihau and Kahoʻolawe count) at the end of Makahiki (after consolidation and mana), or the last player left. | Revised 12 Dec, replacing 4.2's 22 of the 29 principal moku. |
| Lesser aliʻi | Dropped from the game. Level 8 gives a koa, a pīkoi and an ihe (4.2: a lesser aliʻi, a pīkoi and an ihe); the −4 drop row risks one deserter (4.2: lesser aliʻi desert). Older saved games' lesser aliʻi become koa. | Decided 10 Dec: its role was always ambiguous, and choosing a successor from lua, maʻa or koa covers it. |
| Single combat | Land battles and landings with 20+ units in the battle, 8+ on the weaker side, and somewhere for the defenders to withdraw to. Offered once, before the fighting, by standing orders: challenge (never / with our best champion / with our aliʻi if theirs is there), accept a champion's challenge or decline, honour a lost duel or fight on. Reviewed at the start of round 2. | Decided 11 Dec. |
| Aliʻi challenges | When both aliʻi are present and either side challenges with theirs, the other aliʻi must accept. | Decided 11 Dec: lets a weaker player force a stronger one to risk their aliʻi. |
| The duel | Champions strike at the same time each round on their land value; a hit rolls on the severity table for 1–5 damage (aliʻi and lua strike harder). 5 hit points, 7 for aliʻi and lua. Lua improve each round; an aliʻi also shoots on 7+ in round 1. A pīkoi tries its trip first each round: a trip cancels the other strike, then the pīkoi strikes on 5+. | Decided 11 Dec. |
| After the duel | The loser honours it (defenders withdraw; attackers call off the attack, never having left) or fights on: −1 mana defending, −2 attacking. Declining a champion's challenge costs the stronger side (more units) −1. | Decided 11 Dec. |
| Both champions fall | Two aliʻi: no battle; the attacker withdraws with their aliʻi's body; +2 each, the −3 waived, no defections, then the usual succession. Two regular champions: the attacker presses on on 50%, otherwise pulls back; no penalty, no battle won or lost. | Decided 11 Dec. |
| Setup options | Chosen on a new-game screen: 2–7 players, names and colours; moku dealt at random (default) or from ranked lists; starting units placed by each player or at random; hot-seat privacy; seed. | Decided 15 Dec. Batch picking of moku left for later, if players aren't happy with ranked lists. |
| Ranked deal | Each player ranks at least twice their share of the 29 principal moku (at most all 29). Dealt in snake order (the first round's dice order, then reversed, and so on); each player takes the highest moku on their list still free. A player whose list runs out gets the free moku bordering most of theirs (ties at random). Each moku dealt gets a pololū. One email round, before placement. | Decided 15 Dec. |
| Placing starting units | One submission: 4 more pololū and 2 pīkoi in the player's moku (no more than 2 of these in one moku), and the aliʻi with its escort (maʻa, koa) and waʻa in any of their moku, choosing the beach where a moku has two. The escort doesn't count toward the limit of 2. | Confirmed 15 Dec: no aliʻi can be attacked in round 1, so placing everything at once loses little. |
| Hot-seat privacy | A "pass to [name]" screen between players in setup and every round (Kauwela, consolidation, hiring). Behind it the map shows only the board itself: no routes, planned positions or moku details. Another player's tab, submitted or not, opens their hand-over screen. Rewatching a replay returns to the same player. Off: one person plays every side. | Decided 15 Dec (setup), extended to every round 15 Dec. Quick-start links leave it off unless `&private=1`. |
| Saving | Saved in the browser automatically after every change, unsubmitted orders included; reloading picks the game up where it was. "Save to file" and "load from file" (also on the new-game screen) move a game to another computer or keep a copy. Quick-start links never save. Starting a new game replaces the saved one. | Requested 15 Dec: essential before friends play the demo. |
| Publishing | Public GitHub repository and GitHub Pages (free and open). Copyright line on the page: "Aliʻi Ai Moku™ was created by Kalani L. Chapman ©". Licence for the code: not chosen yet. | Decided 15 Dec. |
| Game mode | A choice on the new-game screen: on this computer (hot-seat) or online (one browser per player). A demo (one player, the others played by the computer) is still to come. | Requested 15 Dec. |
| Sprites | Waʻa peleleu and lua training ground drawn from your original art, tinted in the owner's colour | Added 10 Dec. |
| ʻOkina and kahakō | Names display the real ʻokina (U+02BB) and use Noto fonts, which draw it and the kahakō correctly | Requested 8 Dec. |

## Architecture

```
src/engine/   Pure rules engine: no DOM, no network. GameState is plain JSON.
              submit(state, player, order) -> new state (or a validation error)
src/ui/       Browser views: SVG board, order entry, game log
src/data/     board.json (generated from the Godot polygon data by tools/convert_board.py)
tests/        Automated tests of the engine
server/       The online game server: api.ts (what it does), game.ts (the Supabase Edge Function), smtp.ts (email)
supabase/     Database scripts, run by hand in number order
```

Planned hosting: Supabase (free tier) for the database, sign-in by emailed link,
server-side resolution and notification emails. GitHub Pages or Netlify for the website.
You will need to create these accounts; I can do the rest.

## Milestones

1. **Foundation** — *done*
   - Board data ported: 31 moku, 20 sea zones, adjacency, beaches, islands, income
   - Game state model; setup per the 4.2 rules (deal chart, starting pololū, extra placements, ali'i, escort and wa'a)
   - SVG board with ownership colours, unit stacks in player colours, zoom and pan, island names
   - Background photo fitted to the coastlines by tools/align_background.py (within about 1 px on every island)
   - 13 automated tests
2. **Kauwela orders and movement** — *done*
   - Order entry by clicking the map:
     - land moves, with the route drawn as an arrow;
     - waʻa: take units aboard, launch, sail, beach, put units ashore (from a beach or straight from the sea zone), scuttle.
   - Aliʻi movement bonuses: 2 moves at mana 3, 3 at mana 8. A waʻa with the aliʻi aboard sails 2 × that.
   - Orders are checked as they're entered, by playing them out on a copy of the board.
   - Resolution: each step, every waʻa does one action, then every land group moves one moku. Within each, players act in priority order.
   - Entering an empty moku takes it. Contacts that need combat are logged and the move stops there, until Milestone 3.
   - Playable locally (hot-seat). After the last player submits, the Kauwela plays back step by step on the full board.
   - Makahiki consolidation moves (income and hiring come in Milestone 4). 41 automated tests.
3. **Combat** — *done*
   - Land battles (missile then melee each round, pīkoi trip-then-kill, lua improving by round, aliʻi missile in round 1 plus melee every round), landings with the defenders' free attack, naval battles (3 rounds, naval hit chances), capture of empty waʻa at sea (4+, crew permitting) and of beached waʻa after a land victory.
   - Battles are fought to the end within the step where forces meet.
   - Standing orders (defaults kept from round to round), with overrides for a moku (response to landings, where to fall back) and for a waʻa (stance at sea):
     - when enemies land: free attack (default), hold and fight, or withdraw before they land;
     - (break-off and aliʻi-retreat orders: removed 15 Dec, with retreating mid-battle);
     - at sea: engage (default), avoid, or engage only if stronger;
     - casualty order, editable.
   - Planned attacks show the chance of taking the moku (simulated 400 times from the forces there now) and average losses for each side.
   - First-round rule: no attacks on an aliʻi's force: a moku with an aliʻi in it, or (14 Dec) a fleet at sea with an aliʻi aboard. An aliʻi's force may still attack forces without an aliʻi.
   - Aliʻi attacks: 1, 2 from mana 5, 3 from mana 10 (moves stay 1 / 2 from mana 3 / 3 from mana 8). Units on an aliʻi's route can join its march.
   - Events that change mana (battles won and lost, aliʻi killed, free attacks by an aliʻi, waʻa captured) are recorded for Milestone 4.
   - Playback marks each battle with ⚔ and lists every round; the combat engine records every die (same dice order, so seeds still reproduce games) for the battle box.
4. **Makahiki** — *done*
   - End of the Kauwela: a player whose aliʻi fell, with no one able to take over, may lose exposed moku to the killer.
   - Mana phase after consolidation: the round's mana change, line by line (islands, battles, waʻa, aliʻi events); a drop applies its row (puaʻa penalty, desertion, training ground dismantled, lua desert, assassination); levels reached bring their gifts; reset to 0 for a new aliʻi; training grounds train a lua; income.
   - Turn order for the next round, by mana (ties by dice).
   - Victory at 24 of the 31 moku (revised 12 Dec), or the last player left; a game-over screen with the standings.
   - Hiring and placement, submitted together: a mana report for each player, the choice of a new aliʻi or waiting a round (promoted at the end of the Makahiki), a hiring panel (puaʻa must come out exactly), placing hired units and gifts by clicking moku (with "place the rest for me"), waʻa beaches, the training ground. The eaten pig.
   - Training grounds drawn on the board; leaderless players marked in the player list; replays for the mana phase and for placement.
   - Engine as before: plain JSON state, seeded dice; earlier saved games still load. 99 automated tests, including 200 random games of up to 6 full rounds.
5. **Finishing the rules** — *done*
   - Champions' single combat (see decisions): eligibility, standing orders, the duel, honouring or fighting on, two champions falling, mana. A prompt at the start of round 2 to review the single-combat orders. The battle box plays the duel first: both champions with hit points, round by round, then what the armies did.
   - Landings: a force that lands can march on ("March on from here…" on the landing order), within its land moves and attacks; defenders can choose to fall back to their waʻa, out to sea, ahead of a landing.
   - Attacks and moves (12 Dec): per-unit attack counts across land, landings and sea; boarding after marching; the aliʻi's fleet.
   - Aliʻi command (12 Dec): waʻa in the aliʻi's fleet get 5 actions at mana 3 and 7 at mana 8; battles at sea cost no action.
   - Weather and foundering: left out (decided 11 Dec).
   - No retreat mid-battle (15 Dec): land battles fought to the end, no fleeing at sea; withdrawal ahead of a landing kept.
   - 126 automated tests.
6. **Setup options** — *done (15 Dec)*
   - New-game screen (players, names, colours, deal, placement, hot-seat privacy, seed); opens on first load. Links with `?players=N` still start a game straight away.
   - Ranked deal: click moku on the map in order (numbered on the map), reorder or remove in the list; dealt in snake order with the neighbour fallback; each player sees which choice each of their moku was.
   - Placing starting units by clicking moku, with "place the rest for me"; the aliʻi's waʻa beach chosen in two steps; withdraw and edit until the last player submits.
   - Hot-seat secrecy in every round (15 Dec).
   - 135 automated tests.
7. **Stand-alone demo** — *done (16 Dec)*: the hot-seat game at https://kalanichapman.github.io/alii-ai-moku/, no server.
   - Saving (automatic, and to and from a file).
   - Code in the public repository `KalaniChapman/alii-ai-moku`; a GitHub Actions workflow tests, builds and publishes on every push to `main`.
   - Licence: none granted yet (all rights reserved).
   - Sign-in by emailed link or code, and usage records (Supabase): visits, and each game's setup, rounds and ending. The usage report (admins only) is read live each time it is opened or refreshed. A game is recorded only when it is started signed in on the website.
   - Records fixed 16 Dec: the database script grants the website access to the `games` and `visits` tables (needed by Supabase projects made since 30 May 2026); a visit counts only once it is saved; admins see a message when a record can't be saved; signing out and back in keeps the game's record.
8. **Online** — *published 17 Dec; first real game and emails still to be checked*
   - The host creates a game on the new-game screen ("Online"), choosing for each seat: me, someone I invite, or the computer. One person can hold several seats (a 2v2 with two people). Invitations go by email or by copied link; each link is for one person. The game starts when everyone has joined, or sooner if the host chooses (the computer keeps empty seats until their players arrive).
   - The server (`server/`, one Supabase Edge Function called "game") holds the game, checks every order, and resolves once all are in. Each browser gets only that player's view: not the dice, nor others' orders, standing orders or Makahiki reports. Fresh dice are drawn for every resolution, so they can't be worked out from earlier rolls.
   - The page checks for changes every 15 seconds; replays not yet seen play on return (the last three at most). Unsubmitted orders are kept in that browser.
   - Emails (through the game's Gmail): invitations, your turn, a reminder, the computer has taken over, game over. Each player can turn them off per game. Whoever's click brings a new turn round isn't emailed for it.
   - Going quiet: the host chooses when a reminder goes (default 2 days) and when the computer takes over (default 7, or never). The host can hand a seat over at any time, other players once it's late. The player can take it back whenever they like.
   - View-only link for spectators, no sign-in needed.
   - Putting a game on one computer online — *built 21 Dec*: "put this game online" at the foot of its panel (signed in). Each seat becomes me, someone I invite, or the computer; the game goes on exactly where it was, with orders already given. The copy kept in the browser is removed. The server checks the game can be read and that it isn't over; the replay of the last turn stays behind (it can be large), but the story so far goes with the game.
   - Publishing steps: run `supabase/002_online_games.sql`; add the GitHub secret `SUPABASE_ACCESS_TOKEN`; add the Supabase function secrets `GMAIL_USER` and `GMAIL_APP_PASSWORD`; push; run `supabase/003_reminders.sql`.
9. **Computer players**
   - The simple bot — *done (16 Dec)*: holds its ground under the player's own standing orders, brings spare units up to its borders in consolidation, hires pololū and koa and places them where it's most exposed. Never attacks or expands. With only computers left to move, a game rests.
   - The attacking bot — *done (20 Dec)*: plays to win, by land and sea, in seats set to "The computer" (`src/engine/strategist.ts`). It sees only the board; weighs every march, attack and landing by the battle odds, what it would win and what it would leave exposed; gathers forces, ships troops between islands, hires, and sets its standing orders. Deterministic and quick (about 10 ms a turn). `tools/bot_league.ts` plays versions against each other.
   - The cautious bot still stands in for people who have gone quiet or handed over their seat.
   - Playing against the computer — *done (20 Dec)*: "Play against the computer" on the opening screen, and computer seats in any game on one computer. If no people are left, the computers can be watched a round at a time.
   - Its aliʻi at sea — *done (20 Dec)*: it sails with its troops where that's the best use of them, weighing the risk of being met at sea, and uses the longer range, repeat landings, extra attacks and marches inland its mana brings. (Waʻa escorting it no longer get its bonuses, since 21 Dec: the bot doesn't yet plan voyages in convoy.) In 120 four-player games between bots, those whose aliʻi could sail won 69 and those whose couldn't 36.
   - Watching the computers — *built 24 Dec*: a game on one computer can have every seat played by the computer. With no people left (none to begin with, or all knocked out), the panel offers "Watch them play on" (each round's replays one after another, by themselves, with "Stop after this round"), "Play the next round", and "Skip to the end" (no replays).
   - Its aliʻi and its waʻa — *built 24 Dec*: the aliʻi is never left with fewer than 2 units: moving up to the front, it goes with the troops (unless they're going somewhere likely to fall, when 2 stay with it); leaving it short of guards counts against any plan; and an aliʻi left short joins the biggest force next door. Empty waʻa don't put out to sea where an enemy fleet with troops could reach them (they're scuttled instead), and sail as short a way as they can with enemies about. Waʻa on a threatened beach beyond what the troops there need are scuttled. (`Temper.guard`, `Temper.scuttle`.) In 60 four-player games against the old ways each: an aliʻi left nearly alone 29 times against 106, and waʻa lost to capture 198 against 915; wins about even (26–30 and 30–29), and games with seven computers last longer (19 rounds against 16).
   - Troops with nothing to do — *built 24 Dec*: troops on land with no border, and a front too far to reach in one Kauwela, are shipped there a stretch at a time: to the furthest beach of theirs on the way, or out at sea where no enemy fleet could catch them, and on from there the next round (`Temper.far`). Fronts are scored by what the troops would add there (`joinGain`), less for each extra round of sailing. Before, troops only went where one voyage could reach. In 40 four-player games against the old way it won 25–15; troops idle behind the lines fell from 63% to about 35%, and games among the bots took 10 rounds instead of 18 (four players) and 12 instead of 19 (seven).
   - Possible next steps: longer-range planning (a goal for each bot, such as an island to complete or a rival to cut down, and moves scored by whether they serve it), several forces timed against one moku, and difficulty levels.
10. **Setup options**
   - Planet Hawaiʻi — *built 24 Dec*: chosen when the game is made, fixed for the game, off by default. Kaʻapuni Honua Channel (`kaapuni-honua`, only in these games) is one sea zone drawn in two corners: north-west of Kauaʻi beside K1 and N1, south-east of Hawaiʻi beside H2 and H3; it's a channel, so no battles there. Each corner has the channel's name and an arrow pointing off the board diagonally; waʻa in it are drawn in both corners. Routes and replays that come in at one corner and leave by the other jump across. Only sea links change (`neighbours`/`seaNeighbours` take the game's setting). The bots use it without changes: in 8 four-player bot games they sent waʻa through it 69 times.
11. **Polish**
   - Quicker orders — *built 24 Dec*:
     - Land: clicking one of your moku picks everyone there who can still move (the aliʻi too), so a click on a neighbour sends them. Clicking a unit on the map picks only that kind (picked out in yellow). The window still adjusts the numbers. Clicking the selected moku again lets it go. A march that can go further (an aliʻi with mana) goes on with each moku clicked; clicking the last one again, or Enter, stops it there. Whoever is left is picked for the next order.
     - Waʻa: choosing a waʻa on a beach picks everyone there to go aboard (the aliʻi first, as many as fit). In Kauwela every sea zone and shore it can reach is lit; clicking one gives the whole voyage: aboard, launch, the shortest way there, and beaching on a shore (`waaVoyages`). A shore in the zone a waʻa is already at sea in still asks: beach, put some ashore, or take some aboard. Fleets the same.
     - Joining on the way — *built 24 Dec*: a march that can go on from where it's got to (an aliʻi's, or one after a landing) takes the player's units there along with it by default, shown as "Joining the march" in the window, where any can be left behind. Units already in the moku where a force lands may now march on with it as one force (rules and engine: `checkInland`, `doInlandStep`); they set off once the force is ashore.
     - Boarding at the right step — *fixed 24 Dec*: who a waʻa can take aboard is worked out for the step it boards in (each step the waʻa act first, then every land move goes one moku), so units marching in during that step aren't offered, nor units still to march on from there, nor ones other waʻa take (`embarkPool`). Taking back a march takes the units that relied on it out of later boardings (`pruneEmbarks`). Giving a march on from a landing closes the window.
     - The aliʻi's command — *built 24 Dec*: pointing at the aliʻi on the map, and the foot of the units table, give its mana and what that lets it do (land moves, attacks; sea zones and actions for waʻa with it: `aliiCommandText`). When the Makahiki changes its moves or attacks, a notice in the middle of the map says so as the player's hiring opens, once.
     - The bot's marches take along its units where they land or pass, keeping one where enemies could come (`Temper.gather`): 22–18 in 40 four-player games against not doing so.
     - Rally points: one moku per island, set from the moku's window (⚑ on the map). Each Kauwela and consolidation, units elsewhere on the island move towards it, while none of the player's land joined to it borders anyone else's; "leave in each moku" is none by default. The moves are added to the orders like any others, marked ⚑, and can be removed; units in them can be picked for other orders, which takes them out. Kept in the standing orders (`rally`), which a consolidation now saves too; hidden from other players.
   - Units at a glance — *built 24 Dec*: a table in the upper right of the map (missile, melee, at sea, specials), folded to a button when not wanted; remembered in the browser. Links to the rules' unit table.
   - Opening screen and illustrated rules — *built 20 Dec*
   - Orders window, new-order highlight, order-to-route highlight, bigger waʻa — *built 17 Dec*
   - Replay pacing: quicker for uneventful moves (optional)
   - Mobile layout (deferred 11 Dec: a laptop is assumed for playing moves)

## Rules interpretations to confirm

These are my working assumptions. Tell me if any is wrong.

1. **Turn order:** set automatically by mana, with ties broken by dice. The written rule lets players choose their position in mana order; I left that out to save an email round trip. It can be added back.
2. **Lesser ali'i:** dropped (see decisions).
3. **Kaho'olawe's beach:** the Godot data put it on sea zone M2, but Kaho'olawe is only adjacent to M4. I moved the beach to M4.
4. **Kauwela structure (`aam-v-2` design):**
   - wa'a: 3 actions and 2 range per Kauwela (more in a high-mana ali'i's fleet: see "Aliʻi command");
   - land units: 1 move;
   - all plans resolve in priority order, step by step.
5. **Steps and range:** a waʻa has up to 3 actions per Kauwela (5 or 7 in the aliʻi's fleet; launch, beach, take aboard from the sea, put ashore, scuttle), plus sea moves up to its range, in any order. Taking units aboard while beached is part of launching: no action, no extra step. Every other action and every move takes one step, so busier waʻa arrive later. Confirmed 8–9 Dec.
6. **Battles at sea:** the side that wants the fight starts it (the waʻa that has just arrived, if both do) and spends the attack. Waʻa captured during a Kauwela have no orders until the next one.
7. **Combat details:** Pīkoi trips land on the units the owner would least mind losing (their casualty order). Defenders fall back to the moku named in their orders, else the friendly neighbour with most of their units, else an empty neighbour, else their beached waʻa (not at the beach the enemy landed on). This order is used when withdrawing ahead of a landing and after honouring a lost duel.
8. **Withdrawal ahead of a landing:** the whole defending force withdraws (4.2 allows part of it); to the moku named, or to their waʻa if "out to sea" is chosen and a waʻa big enough is beached on another beach. Units that withdraw by land may still be taken aboard waʻa later in the same Kauwela (4.2 forbids it; not enforced).
9. **At sea, aliʻi and lua:** one shot a round on 7+ (melee value +1); no extra first-round missile shot for aliʻi, and the lua's improvement by round is a land-only rule.
10. **Single combat details:** a regular champion is the side's best unit: lua, then koa, maʻa, ihe, pīkoi, pololū. Ihe and maʻa strike with their missile value each round. If both sides challenge, an aliʻi challenge comes first, then the attacker's. Defenders who honour a lost duel withdraw unharmed, as they would ahead of a landing. After a duel, a battle that follows has no free attack on a landing (only the champion came ashore). The duel counts as the battle won or lost, unless the loser fights on, in which case the battle's result counts instead.
11. **Battles for mana:** withdrawing when enemies land is not a battle: no mana won or lost.
12. **Leaderless players:** a player with no aliʻi and no one to promote keeps playing with the troops that stay loyal: they hold their moku, collect income, hire, and earn mana. A koa or better that they hire can be promoted at the next Makahiki (mana resets to 0 then).
13. **Elimination** (decided 21 Dec): a player with no units, ashore or aboard waʻa, is out. Checked as the Makahiki begins, after consolidation and before income, gifts and training, and again once deserters have left. Moku and waʻa kept only by makaʻāinana don't count: the moku become unclaimed and the waʻa are removed. (Before, a player stayed in while they had any unit, waʻa or moku.)
14. **Promotion details:** units placed this Makahiki aren't candidates until the next one. If every candidate dies during a round of waiting, the player is leaderless (no defection check, as their aliʻi wasn't killed that round).
15. **Gifts:** units from mana levels are placed with the hired units and follow the same spreading rule. The aliʻi's extra moves and attacks follow the current level, as before.
## Running it locally (optional)

Requires Node.js 20+:

```
npm install
npm run dev     # opens the board at http://localhost:5173
npm test        # runs the engine tests
```

URL options for a quick start (skips the new-game screen): `?players=5&seed=123`; add `&deal=ranked` for a ranked deal, `&place=players` to place starting units yourself, `&private=1` for the hand-over screen.

The single-file version (`alii-ai-moku-play.html`, in the Claude folder) is built with `npm run build && python3 tools/build_preview.py ../alii-ai-moku-play.html`, and is rebuilt after every change.
