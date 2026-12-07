-- CreateEnum
CREATE TYPE "GameCategory" AS ENUM ('MATHS', 'STRATEGY', 'MEMORY', 'PUZZLE');

-- CreateEnum
CREATE TYPE "GameModeName" AS ENUM ('SPRINT_DUEL', 'FASTEST_FINGERS_DUELS', 'MIND_SNAP_DUELS');

-- CreateEnum
CREATE TYPE "FollowStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "GameStatus" AS ENUM ('WAITING', 'IN_PROGRESS', 'FINISHED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "GameOutcome" AS ENUM ('WIN', 'LOSS', 'DRAW');

-- CreateTable
CREATE TABLE "user" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_mode" (
    "id" UUID NOT NULL,
    "category" "GameCategory" NOT NULL,
    "name" "GameModeName" NOT NULL,
    "players" INTEGER NOT NULL,
    "duration_s" INTEGER NOT NULL,

    CONSTRAINT "game_mode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_rating" (
    "user_id" UUID NOT NULL,
    "game_mode_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL DEFAULT 1000,
    "games_played" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_rating_pkey" PRIMARY KEY ("user_id","game_mode_id")
);

-- CreateTable
CREATE TABLE "follow" (
    "id" UUID NOT NULL,
    "sender_id" UUID NOT NULL,
    "receiver_id" UUID NOT NULL,
    "status" "FollowStatus" NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game" (
    "id" UUID NOT NULL,
    "game_mode_id" UUID NOT NULL,
    "seed" TEXT NOT NULL,
    "status" "GameStatus" NOT NULL DEFAULT 'WAITING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ended_at" TIMESTAMP(3),
    "winner_id" UUID,

    CONSTRAINT "game_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "game_player" (
    "game_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "correct" INTEGER NOT NULL DEFAULT 0,
    "wrong" INTEGER NOT NULL DEFAULT 0,
    "rating_before" INTEGER NOT NULL,
    "rating_after" INTEGER NOT NULL,
    "outcome" "GameOutcome" NOT NULL,
    "ended_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "game_player_pkey" PRIMARY KEY ("game_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_username_key" ON "user"("username");

-- CreateIndex
CREATE UNIQUE INDEX "user_email_key" ON "user"("email");

-- CreateIndex
CREATE UNIQUE INDEX "game_mode_name_key" ON "game_mode"("name");

-- CreateIndex
CREATE INDEX "user_rating_game_mode_id_rating_idx" ON "user_rating"("game_mode_id", "rating" DESC);

-- CreateIndex
CREATE INDEX "follow_receiver_id_idx" ON "follow"("receiver_id");

-- CreateIndex
CREATE INDEX "follow_sender_id_idx" ON "follow"("sender_id");

-- CreateIndex
CREATE UNIQUE INDEX "follow_sender_id_receiver_id_key" ON "follow"("sender_id", "receiver_id");

-- CreateIndex
CREATE INDEX "game_player_user_id_ended_at_idx" ON "game_player"("user_id", "ended_at" DESC);

-- AddForeignKey
ALTER TABLE "user_rating" ADD CONSTRAINT "user_rating_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_rating" ADD CONSTRAINT "user_rating_game_mode_id_fkey" FOREIGN KEY ("game_mode_id") REFERENCES "game_mode"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow" ADD CONSTRAINT "follow_sender_id_fkey" FOREIGN KEY ("sender_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "follow" ADD CONSTRAINT "follow_receiver_id_fkey" FOREIGN KEY ("receiver_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game" ADD CONSTRAINT "game_game_mode_id_fkey" FOREIGN KEY ("game_mode_id") REFERENCES "game_mode"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game" ADD CONSTRAINT "game_winner_id_fkey" FOREIGN KEY ("winner_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_player" ADD CONSTRAINT "game_player_game_id_fkey" FOREIGN KEY ("game_id") REFERENCES "game"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "game_player" ADD CONSTRAINT "game_player_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE;
