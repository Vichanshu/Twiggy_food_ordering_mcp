"""Input and output models of the eight MCP tools.

Outputs mirror the REST responses in apps/web/lib/contracts, and both are tested
against the example files in contracts/mocks.
"""

from typing import Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

Diet = Literal["veg", "jain", "eggetarian", "nonveg"]
VegType = Literal["veg", "egg", "nonveg"]
Allergen = Literal["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"]
OrderStatus = Literal[
    "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"
]

# The REST endpoint each tool calls.
TOOL_ENDPOINTS = {
    "search_restaurants": ("get", "/api/restaurants"),
    "get_menu": ("get", "/api/restaurants/{id}/menu"),
    "add_to_cart": ("post", "/api/cart/items"),
    "view_cart": ("get", "/api/cart"),
    "preview_order": ("post", "/api/orders/preview"),
    "place_order": ("post", "/api/orders"),
    "track_order": ("get", "/api/orders/{id}"),
    "cancel_order": ("post", "/api/orders/{id}/cancel"),
}


class Model(BaseModel):
    # A misspelled or extra field is an error, not silently dropped.
    model_config = ConfigDict(extra="forbid")


class Input(Model):
    # No type conversion, as in zod: "2" and true are not quantities.
    model_config = ConfigDict(extra="forbid", strict=True)


# Inputs. Diet and allergens are plain strings because the server accepts aliases.


class SearchRestaurantsInput(Input):
    city: str | None = None
    cuisine: str | None = None
    query: str | None = Field(None, max_length=100)
    diet: str | None = None
    exclude_allergens: list[str] | None = None
    max_price: int | None = Field(None, gt=0)
    max_total: int | None = Field(None, gt=0)
    min_rating: float | None = Field(None, ge=0, le=5)
    max_eta_minutes: int | None = Field(None, gt=0)
    min_spice_level: int | None = Field(None, ge=0, le=5)
    open_only: bool = True
    page: int = Field(1, ge=1)
    limit: int = Field(10, ge=1, le=50)
    sort_by: Literal["eta", "rating", "price", "name"] = "eta"
    sort_order: Literal["asc", "desc"] = "asc"


class GetMenuInput(Input):
    restaurant_id: str = Field(min_length=1)
    diet: str | None = None
    exclude_allergens: list[str] | None = None
    max_price: int | None = Field(None, gt=0)


class AddToCartInput(Input):
    dish_id: str = Field(min_length=1)
    # The upper limit is configurable and enforced by the REST API.
    quantity: int = Field(ge=0)
    mode: Literal["add", "set"] = "add"
    diet: str | None = None
    exclude_allergens: list[str] | None = None
    max_total: int | None = Field(None, gt=0)

    @model_validator(mode="after")
    def zero_only_when_setting(self) -> "AddToCartInput":
        if self.quantity == 0 and self.mode == "add":
            raise ValueError("quantity 0 removes an item and needs mode set")
        return self


class ViewCartInput(Input):
    pass


class PreviewOrderInput(Input):
    max_total: int | None = Field(None, gt=0)
    exclude_allergens: list[str] | None = None
    acknowledged_total: int | None = Field(None, ge=0)
    cart_version: int | None = Field(None, ge=0)

    @model_validator(mode="after")
    def acknowledgement_is_complete(self) -> "PreviewOrderInput":
        if (self.acknowledged_total is None) != (self.cart_version is None):
            raise ValueError("acknowledged_total and cart_version go together")
        return self


class PlaceOrderInput(Input):
    confirmation_id: str = Field(min_length=1)


class TrackOrderInput(Input):
    order_id: str = Field(min_length=1)


class CancelOrderInput(Input):
    order_id: str = Field(min_length=1)


# Outputs.


class Dish(Model):
    id: str
    restaurant_id: str
    name: str
    veg_type: VegType
    jain_friendly: bool
    spice_level: int
    allergens: list[Allergen]
    price: int
    prep_minutes: int
    rating: float
    eta_minutes: int


class Restaurant(Model):
    id: str
    name: str
    city: str
    cuisine: str
    rating: float
    price_band: int
    open_hours: str
    is_open: bool
    open_now: bool
    eta_minutes: int


class SearchResult(Restaurant):
    dishes: list[Dish] = Field(max_length=5)
    matching_dish_count: int


class SearchRestaurantsOutput(Model):
    restaurants: list[SearchResult]
    hidden_unsafe_dishes: int
    total: int
    page: int
    limit: int
    has_more: bool


class MenuOutput(Model):
    restaurant: Restaurant
    dishes: list[Dish]
    hidden_unsafe_dishes: int


class RestaurantRef(Model):
    id: str
    name: str


class Item(Model):
    dish_id: str
    name: str
    veg_type: VegType
    allergens: list[Allergen]
    unit_price: int
    quantity: int
    line_total: int


class CartOutput(Model):
    version: int
    restaurant: RestaurantRef | None
    items: list[Item]
    total: int
    eta_minutes: int | None
    max_total: int | None
    diet: Diet | None
    excluded_allergens: list[Allergen]


class PreviewOutput(Model):
    """status "ready" has a confirmation id. "consent_required" never has one."""

    status: Literal["ready", "consent_required"]
    cart_version: int
    total: int
    threshold: int | None = None
    confirmation_id: str | None = None
    expires_at: AwareDatetime | None = None
    restaurant: RestaurantRef | None = None
    items: list[Item] | None = None
    eta_minutes: int | None = None
    address: str | None = None
    warnings: list[str] | None = None

    @model_validator(mode="after")
    def fields_match_the_status(self) -> "PreviewOutput":
        # address may be null in a ready preview, so it is not required.
        required = (
            self.confirmation_id,
            self.expires_at,
            self.restaurant,
            self.items,
            self.eta_minutes,
            self.warnings,
        )
        if self.status == "ready":
            if self.threshold is not None or any(value is None for value in required):
                raise ValueError("a ready preview needs a confirmation and the order summary")
        elif self.threshold is None or any(v is not None for v in (*required, self.address)):
            raise ValueError("consent_required has only the total, cart version and threshold")
        return self


class TimelineEntry(Model):
    status: OrderStatus
    at: AwareDatetime


class OrderOutput(Model):
    """Returned by place_order, track_order and cancel_order."""

    id: str
    status: OrderStatus
    restaurant: RestaurantRef
    items: list[Item]
    total: int
    eta_minutes: int
    placed_at: AwareDatetime
    timeline: list[TimelineEntry]
