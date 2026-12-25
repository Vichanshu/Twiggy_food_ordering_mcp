-- The longest delivery time the user will accept for this order. Null: no limit.
ALTER TABLE "carts" ADD COLUMN "max_eta_minutes" INTEGER;

ALTER TABLE "carts" ADD CONSTRAINT "carts_max_eta_positive" CHECK ("max_eta_minutes" > 0);
