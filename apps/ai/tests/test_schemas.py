import json
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator  # type: ignore[import-untyped]
from pydantic import BaseModel, ValidationError

from app.mcp import schemas

CONTRACTS = Path(__file__).parents[3] / "contracts"

TOOL_INPUTS: dict[str, type[schemas.Model]] = {
    "search_restaurants": schemas.SearchRestaurantsInput,
    "get_menu": schemas.GetMenuInput,
    "add_to_cart": schemas.AddToCartInput,
    "view_cart": schemas.ViewCartInput,
    "preview_order": schemas.PreviewOrderInput,
    "place_order": schemas.PlaceOrderInput,
    "track_order": schemas.TrackOrderInput,
    "cancel_order": schemas.CancelOrderInput,
}


def load(path: str) -> dict[str, Any]:
    data: dict[str, Any] = json.loads((CONTRACTS / path).read_text())
    return data


@pytest.mark.parametrize(
    ("mock", "model"),
    [
        ("search", schemas.SearchRestaurantsOutput),
        ("menu", schemas.MenuOutput),
        ("cart", schemas.CartOutput),
        ("preview-ready", schemas.PreviewOutput),
        ("preview-consent", schemas.PreviewOutput),
        ("order", schemas.OrderOutput),
        ("order-cancelled", schemas.OrderOutput),
    ],
)
def test_example_response_matches_the_tool_output(mock: str, model: type[BaseModel]) -> None:
    model.model_validate(load(f"mocks/{mock}.json"))


@pytest.mark.parametrize("tool", TOOL_INPUTS)
def test_tool_maps_to_a_documented_endpoint(tool: str) -> None:
    method, path = schemas.TOOL_ENDPOINTS[tool]
    operation = load("openapi.json")["paths"][path][method]

    accepted = {parameter["name"] for parameter in operation["parameters"]}
    if "requestBody" in operation:
        body = operation["requestBody"]["content"]["application/json"]["schema"]
        accepted |= set(body["properties"])

    # The path parameter {id} is named after what it identifies in tool inputs.
    renamed = {"restaurant_id": "id", "order_id": "id"}
    sent = {renamed.get(name, name) for name in TOOL_INPUTS[tool].model_fields}
    assert sent == accepted


def test_the_tools_are_the_eight_in_the_brief() -> None:
    brief = [
        "search_restaurants",
        "get_menu",
        "add_to_cart",
        "view_cart",
        "preview_order",
        "place_order",
        "track_order",
        "cancel_order",
    ]
    assert list(TOOL_INPUTS) == brief
    assert list(schemas.TOOL_ENDPOINTS) == brief


@pytest.mark.parametrize("model", TOOL_INPUTS.values())
def test_tool_inputs_refuse_unknown_fields_and_type_conversion(model: type[schemas.Model]) -> None:
    assert model.model_config["extra"] == "forbid"
    assert model.model_config["strict"] is True


def test_place_order_still_takes_only_the_confirmation_id() -> None:
    assert list(schemas.PlaceOrderInput.model_fields) == ["confirmation_id"]


def test_tools_take_no_user_id() -> None:
    assert not any("user_id" in model.model_fields for model in TOOL_INPUTS.values())


CASES = load("cases.json")
SHARED_INPUTS = [(tool, case) for tool, cases in CASES["inputs"].items() for case in cases]


@pytest.mark.parametrize(
    ("tool", "case"), SHARED_INPUTS, ids=[f"{tool}: {case['why']}" for tool, case in SHARED_INPUTS]
)
def test_shared_input_case(tool: str, case: dict[str, Any]) -> None:
    if case["valid"]:
        TOOL_INPUTS[tool].model_validate(case["input"])
        return
    with pytest.raises(ValidationError):
        TOOL_INPUTS[tool].model_validate(case["input"])


def test_ready_preview_needs_the_address_field() -> None:
    preview = load("mocks/preview-ready.json")
    del preview["address"]
    with pytest.raises(ValidationError):
        schemas.PreviewOutput.model_validate(preview)


@pytest.mark.parametrize("case", CASES["invalid_responses"], ids=lambda case: case["why"])
def test_broken_response_is_refused(case: dict[str, Any]) -> None:
    models: dict[str, type[BaseModel]] = {
        "cart": schemas.CartOutput,
        "preview-ready": schemas.PreviewOutput,
        "preview-consent": schemas.PreviewOutput,
        "order": schemas.OrderOutput,
    }
    response = load(f"mocks/{case['mock']}.json") | case["change"]
    with pytest.raises(ValidationError):
        models[case["mock"]].model_validate(response)


@pytest.mark.parametrize(
    ("tool", "case"), SHARED_INPUTS, ids=[f"{tool}: {case['why']}" for tool, case in SHARED_INPUTS]
)
def test_openapi_agrees_with_shared_input_case(tool: str, case: dict[str, Any]) -> None:
    method, path = schemas.TOOL_ENDPOINTS[tool]
    body = load("openapi.json")["paths"][path][method]["requestBody"]
    schema = body["content"]["application/json"]["schema"]
    assert Draft202012Validator(schema).is_valid(case["input"]) == case["valid"]
