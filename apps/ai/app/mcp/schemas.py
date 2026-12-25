"""Input and output models of the eight MCP tools.

Outputs mirror the REST responses in apps/web/lib/contracts, and both are tested
against the example files in contracts/mocks.
"""

from typing import Annotated, Literal

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    RootModel,
    field_validator,
    model_validator,
)

Diet = Literal["veg", "jain", "eggetarian", "nonveg"]
VegType = Literal["veg", "egg", "nonveg"]
Allergen = Literal["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"]
OrderStatus = Literal[
    "PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"
]

Id = Annotated[str, Field(min_length=1)]
# Money, counts, versions and minutes are never negative.
Count = Annotated[int, Field(ge=0)]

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


def refuse_null(value: object) -> object:
    """REST body fields may be left out but not sent as null. Runs only on sent values."""
    if value is None:
        raise ValueError("leave the field out instead of sending null")
    return value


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
    quantity: int = Field(1, ge=0)
    mode: Literal["add", "set"] = "add"
    diet: str | None = None
    exclude_allergens: list[str] | None = None
    max_total: int | None = Field(None, gt=0)
    max_eta_minutes: int | None = Field(None, gt=0, le=1440)
    reset: bool = Field(
        False,
        description="Start a new order: clear the cart and its restrictions, then add this dish. "
        "Use only when the user explicitly asks for a new order, never to swap a dish. "
        "Profile restrictions are not affected.",
    )

    _no_null = field_validator(
        "diet", "exclude_allergens", "max_total", "max_eta_minutes", mode="before"
    )(refuse_null)

    @model_validator(mode="after")
    def quantity_fits_the_mode(self) -> "AddToCartInput":
        if self.mode == "set" and "quantity" not in self.model_fields_set:
            raise ValueError("mode set needs a quantity")
        if self.quantity == 0 and self.mode == "add":
            raise ValueError("quantity 0 removes an item and needs mode set")
        if self.quantity == 0 and self.reset:
            raise ValueError("reset starts a new order with a dish, so quantity cannot be 0")
        return self


class ViewCartInput(Input):
    pass


class PreviewOrderInput(Input):
    max_total: int | None = Field(None, gt=0)
    exclude_allergens: list[str] | None = None
    acknowledged_total: int | None = Field(None, ge=0)
    cart_version: int | None = Field(None, ge=0)

    _no_null = field_validator(
        "max_total", "exclude_allergens", "acknowledged_total", "cart_version", mode="before"
    )(refuse_null)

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
    id: Id
    restaurant_id: Id
    name: str
    veg_type: VegType
    jain_friendly: bool
    spice_level: int = Field(ge=0, le=5)
    allergens: list[Allergen]
    price: Count
    prep_minutes: Count
    rating: float
    eta_minutes: Count


class Restaurant(Model):
    id: Id
    name: str
    city: str
    cuisine: str
    rating: float
    price_band: int
    open_hours: str
    is_open: bool
    open_now: bool
    eta_minutes: Count


class SearchResult(Restaurant):
    dishes: list[Dish] = Field(max_length=5)
    matching_dish_count: Count


class SearchRestaurantsOutput(Model):
    restaurants: list[SearchResult]
    hidden_unsafe_dishes: Count
    total: Count
    page: int = Field(ge=1)
    limit: int = Field(ge=1)
    has_more: bool


class MenuOutput(Model):
    restaurant: Restaurant
    dishes: list[Dish]
    hidden_unsafe_dishes: Count


class RestaurantRef(Model):
    id: Id
    name: str


class Item(Model):
    dish_id: Id
    name: str
    veg_type: VegType
    allergens: list[Allergen]
    unit_price: Count
    quantity: int = Field(gt=0)
    line_total: Count


class CartOutput(Model):
    version: Count
    restaurant: RestaurantRef | None
    items: list[Item]
    total: Count
    eta_minutes: Count | None
    max_total: Count | None
    max_eta_minutes: Count | None
    diet: Diet | None
    excluded_allergens: list[Allergen]


class ReadyPreview(Model):
    status: Literal["ready"]
    confirmation_id: Id
    expires_at: AwareDatetime
    cart_version: Count
    restaurant: RestaurantRef
    items: list[Item]
    total: Count
    eta_minutes: Count
    address: str | None
    warnings: list[str]


class ConsentPreview(Model):
    status: Literal["consent_required"]
    cart_version: Count
    total: Count
    threshold: Count


class PreviewOutput(RootModel[ReadyPreview | ConsentPreview]):
    """Only a "ready" preview has a confirmation id."""


class TimelineEntry(Model):
    status: OrderStatus
    at: AwareDatetime


class OrderOutput(Model):
    """Returned by place_order, track_order and cancel_order."""

    id: Id
    status: OrderStatus
    restaurant: RestaurantRef
    items: list[Item]
    total: Count
    eta_minutes: Count
    placed_at: AwareDatetime
    timeline: list[TimelineEntry]
