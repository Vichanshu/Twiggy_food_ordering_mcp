-- CreateTable
CREATE TABLE "group_orders" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "closed_at" TIMESTAMPTZ(3),
    "order_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "max_total" INTEGER,
    "max_eta_minutes" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_members" (
    "group_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "diet" "diet",
    "excluded_allergens" "allergen"[],
    "joined_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "group_members_pkey" PRIMARY KEY ("group_id","user_id")
);

-- CreateTable
CREATE TABLE "group_items" (
    "group_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "dish_id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,

    CONSTRAINT "group_items_pkey" PRIMARY KEY ("group_id","user_id","dish_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "group_orders_token_hash_key" ON "group_orders"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "group_orders_order_id_key" ON "group_orders"("order_id");

-- CreateIndex
CREATE INDEX "group_orders_owner_id_idx" ON "group_orders"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "group_orders_id_restaurant_id_key" ON "group_orders"("id", "restaurant_id");

-- CreateIndex
CREATE INDEX "group_members_user_id_idx" ON "group_members"("user_id");

-- AddForeignKey
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "group_orders"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_items" ADD CONSTRAINT "group_items_group_id_user_id_fkey" FOREIGN KEY ("group_id", "user_id") REFERENCES "group_members"("group_id", "user_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_items" ADD CONSTRAINT "group_items_group_id_restaurant_id_fkey" FOREIGN KEY ("group_id", "restaurant_id") REFERENCES "group_orders"("id", "restaurant_id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "group_items" ADD CONSTRAINT "group_items_dish_id_restaurant_id_fkey" FOREIGN KEY ("dish_id", "restaurant_id") REFERENCES "dishes"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Rules Prisma cannot express.
ALTER TABLE "group_items" ADD CONSTRAINT "group_items_quantity_positive" CHECK ("quantity" > 0);
ALTER TABLE "group_orders" ADD CONSTRAINT "group_orders_version_not_negative" CHECK ("version" >= 0);
CREATE UNIQUE INDEX "group_orders_one_open_per_owner" ON "group_orders"("owner_id") WHERE "closed_at" IS NULL;
