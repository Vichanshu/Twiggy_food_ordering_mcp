-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "diet" AS ENUM ('veg', 'jain', 'eggetarian', 'nonveg');

-- CreateEnum
CREATE TYPE "veg_type" AS ENUM ('veg', 'egg', 'nonveg');

-- CreateEnum
CREATE TYPE "allergen" AS ENUM ('dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish');

-- CreateEnum
CREATE TYPE "token_channel" AS ENUM ('session', 'mcp', 'genie');

-- CreateEnum
CREATE TYPE "order_channel" AS ENUM ('mcp', 'genie');

-- CreateEnum
CREATE TYPE "question_type" AS ENUM ('consent', 'confirmation');

-- CreateEnum
CREATE TYPE "question_status" AS ENUM ('open', 'accepted', 'rejected', 'closed');

-- CreateEnum
CREATE TYPE "location_source" AS ENUM ('saved', 'city_centre');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT,
    "password_hash" TEXT,
    "name" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profiles" (
    "user_id" TEXT NOT NULL,
    "address" TEXT,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "city" TEXT NOT NULL,
    "diet" "diet" NOT NULL,
    "allergens" "allergen"[],
    "budget" INTEGER NOT NULL DEFAULT 500,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "auth_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "channel" "token_channel" NOT NULL,
    "conversation_id" TEXT,
    "expires_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "restaurants" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "cuisine" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "rating" DOUBLE PRECISION NOT NULL,
    "open_hours" TEXT NOT NULL,
    "is_open" BOOLEAN NOT NULL,
    "price_band" INTEGER NOT NULL,

    CONSTRAINT "restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dishes" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "veg_type" "veg_type" NOT NULL,
    "jain_friendly" BOOLEAN NOT NULL,
    "spice_level" INTEGER NOT NULL,
    "allergens" "allergen"[],
    "price" INTEGER NOT NULL,
    "prep_minutes" INTEGER NOT NULL,
    "rating" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "dishes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "carts" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "restaurant_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "max_total" INTEGER,
    "diet" "diet",
    "excluded_allergens" "allergen"[],

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_items" (
    "cart_id" TEXT NOT NULL,
    "dish_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("cart_id","dish_id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "title" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_confirmations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel" "order_channel" NOT NULL,
    "conversation_id" TEXT,
    "cart_version" INTEGER NOT NULL,
    "profile_version" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "high_value_consents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "channel" "order_channel" NOT NULL,
    "conversation_id" TEXT,
    "cart_version" INTEGER NOT NULL,
    "profile_version" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "high_value_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_questions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "type" "question_type" NOT NULL,
    "status" "question_status" NOT NULL DEFAULT 'open',
    "cart_version" INTEGER NOT NULL,
    "profile_version" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "confirmation_id" TEXT,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "answered_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_questions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "genie_approvals" (
    "id" TEXT NOT NULL,
    "confirmation_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "conversation_id" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "genie_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "confirmation_id" TEXT NOT NULL,
    "total" INTEGER NOT NULL,
    "eta_minutes" INTEGER NOT NULL,
    "delivery_address" TEXT,
    "delivery_city" TEXT NOT NULL,
    "delivery_lat" DOUBLE PRECISION NOT NULL,
    "delivery_lng" DOUBLE PRECISION NOT NULL,
    "location_source" "location_source" NOT NULL,
    "placed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "order_id" TEXT NOT NULL,
    "dish_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "veg_type" "veg_type" NOT NULL,
    "allergens" "allergen"[],
    "unit_price" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("order_id","dish_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "auth_tokens_token_hash_key" ON "auth_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "auth_tokens_user_id_idx" ON "auth_tokens"("user_id");

-- CreateIndex
CREATE INDEX "restaurants_city_cuisine_idx" ON "restaurants"("city", "cuisine");

-- CreateIndex
CREATE INDEX "dishes_restaurant_id_idx" ON "dishes"("restaurant_id");

-- CreateIndex
CREATE UNIQUE INDEX "dishes_id_restaurant_id_key" ON "dishes"("id", "restaurant_id");

-- CreateIndex
CREATE UNIQUE INDEX "carts_user_id_key" ON "carts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "carts_id_restaurant_id_key" ON "carts"("id", "restaurant_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_id_user_id_key" ON "conversations"("id", "user_id");

-- CreateIndex
CREATE INDEX "order_confirmations_user_id_idx" ON "order_confirmations"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_confirmations_id_user_id_key" ON "order_confirmations"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_confirmations_id_user_id_conversation_id_key" ON "order_confirmations"("id", "user_id", "conversation_id");

-- CreateIndex
CREATE INDEX "high_value_consents_user_id_idx" ON "high_value_consents"("user_id");

-- CreateIndex
CREATE INDEX "approval_questions_conversation_id_idx" ON "approval_questions"("conversation_id");

-- CreateIndex
CREATE UNIQUE INDEX "genie_approvals_confirmation_id_key" ON "genie_approvals"("confirmation_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_confirmation_id_key" ON "orders"("confirmation_id");

-- CreateIndex
CREATE INDEX "orders_user_id_placed_at_idx" ON "orders"("user_id", "placed_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_id_restaurant_id_key" ON "orders"("id", "restaurant_id");

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "auth_tokens" ADD CONSTRAINT "auth_tokens_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "dishes" ADD CONSTRAINT "dishes_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cart_id_restaurant_id_fkey" FOREIGN KEY ("cart_id", "restaurant_id") REFERENCES "carts"("id", "restaurant_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_dish_id_restaurant_id_fkey" FOREIGN KEY ("dish_id", "restaurant_id") REFERENCES "dishes"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_confirmations" ADD CONSTRAINT "order_confirmations_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "high_value_consents" ADD CONSTRAINT "high_value_consents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "high_value_consents" ADD CONSTRAINT "high_value_consents_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_questions" ADD CONSTRAINT "approval_questions_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approval_questions" ADD CONSTRAINT "approval_questions_confirmation_id_user_id_conversation_id_fkey" FOREIGN KEY ("confirmation_id", "user_id", "conversation_id") REFERENCES "order_confirmations"("id", "user_id", "conversation_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "genie_approvals" ADD CONSTRAINT "genie_approvals_confirmation_id_user_id_conversation_id_fkey" FOREIGN KEY ("confirmation_id", "user_id", "conversation_id") REFERENCES "order_confirmations"("id", "user_id", "conversation_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "genie_approvals" ADD CONSTRAINT "genie_approvals_conversation_id_user_id_fkey" FOREIGN KEY ("conversation_id", "user_id") REFERENCES "conversations"("id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_confirmation_id_user_id_fkey" FOREIGN KEY ("confirmation_id", "user_id") REFERENCES "order_confirmations"("id", "user_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_restaurant_id_fkey" FOREIGN KEY ("order_id", "restaurant_id") REFERENCES "orders"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_dish_id_restaurant_id_fkey" FOREIGN KEY ("dish_id", "restaurant_id") REFERENCES "dishes"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Rules Prisma's schema cannot express. They are written by hand.

ALTER TABLE "users" ADD CONSTRAINT "users_login_complete"
  CHECK (("email" IS NULL) = ("password_hash" IS NULL));

ALTER TABLE "profiles"
  ADD CONSTRAINT "profiles_budget_positive" CHECK ("budget" > 0),
  ADD CONSTRAINT "profiles_version_positive" CHECK ("version" >= 1);

ALTER TABLE "restaurants"
  ADD CONSTRAINT "restaurants_rating_range" CHECK ("rating" BETWEEN 0 AND 5),
  ADD CONSTRAINT "restaurants_price_band_range" CHECK ("price_band" BETWEEN 1 AND 4);

ALTER TABLE "dishes"
  ADD CONSTRAINT "dishes_spice_level_range" CHECK ("spice_level" BETWEEN 0 AND 5),
  ADD CONSTRAINT "dishes_rating_range" CHECK ("rating" BETWEEN 0 AND 5),
  ADD CONSTRAINT "dishes_price_not_negative" CHECK ("price" >= 0),
  ADD CONSTRAINT "dishes_prep_not_negative" CHECK ("prep_minutes" >= 0);

ALTER TABLE "carts"
  ADD CONSTRAINT "carts_version_not_negative" CHECK ("version" >= 0),
  ADD CONSTRAINT "carts_max_total_positive" CHECK ("max_total" > 0);

ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_quantity_positive" CHECK ("quantity" > 0);

-- Browser and Genie tokens expire; only a Genie token belongs to a conversation.
ALTER TABLE "auth_tokens"
  ADD CONSTRAINT "auth_tokens_expiry_required" CHECK ("channel" = 'mcp' OR "expires_at" IS NOT NULL),
  ADD CONSTRAINT "auth_tokens_conversation_is_genie"
    CHECK (("channel" = 'genie') = ("conversation_id" IS NOT NULL));

ALTER TABLE "order_confirmations"
  ADD CONSTRAINT "order_confirmations_conversation_is_genie"
    CHECK (("channel" = 'genie') = ("conversation_id" IS NOT NULL)),
  ADD CONSTRAINT "order_confirmations_total_not_negative" CHECK ("total" >= 0);

ALTER TABLE "high_value_consents"
  ADD CONSTRAINT "high_value_consents_conversation_is_genie"
    CHECK (("channel" = 'genie') = ("conversation_id" IS NOT NULL)),
  ADD CONSTRAINT "high_value_consents_total_not_negative" CHECK ("total" >= 0);

ALTER TABLE "approval_questions"
  ADD CONSTRAINT "approval_questions_confirmation_matches_type"
    CHECK (("type" = 'confirmation') = ("confirmation_id" IS NOT NULL)),
  ADD CONSTRAINT "approval_questions_total_not_negative" CHECK ("total" >= 0);

CREATE UNIQUE INDEX "approval_questions_one_open_per_conversation"
  ON "approval_questions" ("conversation_id") WHERE "status" = 'open';

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_total_not_negative" CHECK ("total" >= 0),
  ADD CONSTRAINT "orders_eta_not_negative" CHECK ("eta_minutes" >= 0);

ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_quantity_positive" CHECK ("quantity" > 0),
  ADD CONSTRAINT "order_items_price_not_negative" CHECK ("unit_price" >= 0);
