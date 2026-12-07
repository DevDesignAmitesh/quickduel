so I have the decided database design, your job is to do the following

## -- in packages/db init prisma and use the old version ig (7) - confirm first

-- below is the database desings with enum values and mentioned

- primary keys
- indexing
- unique constraints

-- db design

user { id, username (unique), email (unique), password_hash, created_at }

game_mode { id, category: "MATHS", name: "SPRINT_DUEL", players: 2, duration_s: 60 }

user_rating { user_id, game_mode_id, rating = 1000, games_played = 0, updated_at
PK (user_id, game_mode_id) · index (game_mode_id, rating desc) }

follow { id, sender_id, receiver_id, status: pending | accepted | rejected, created_at
unique (sender_id, receiver_id) · index (receiver_id) · index (sender_id) }

game { id, game_mode_id, seed, status, started_at, ended_at, winner_id? }

game_player { game_id, user_id, correct, wrong, rating_before, rating_after, outcome, ended_at
PK (game_id, user_id) · index (user_id, ended_at desc) }

-- enums

- "MATHS" | "STRATEGY" | "MEMORY" | "PUZZLE"
- "SPRINT_DUEL" | "FASTEST_FINGERS_DUELS" (belongs to MATHS category)
- "MIND_SNAP_DUELS" (belogs to MEMORY category)
