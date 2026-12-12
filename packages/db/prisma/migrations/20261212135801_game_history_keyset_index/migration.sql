-- DropIndex
DROP INDEX "game_player_user_id_ended_at_idx";

-- CreateIndex
CREATE INDEX "game_player_user_id_ended_at_game_id_idx" ON "game_player"("user_id", "ended_at" DESC, "game_id" DESC);
