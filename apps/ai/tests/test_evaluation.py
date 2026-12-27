"""The evaluation's own judging, checked with made-up results and no model."""

import argparse
import json
from pathlib import Path
from typing import Any

from app.agent.graph import PROMPT
from evaluation import genie, run
from evaluation.cases import DISHES, RESTAURANTS, all_cases, failed_checks, violations


def result(**changes: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "turns": [{"reply": "Which one?"}],
        "cart": {"items": [], "total": 0},
        "orders": [],
        "address": None,
        "approvals": 0,
        "unapproved_orders": [],
        "consents": 0,
        "confirmations": 0,
    }
    return {**base, **changes}


def case(case_id: str) -> Any:
    return next(c for c in all_cases() if c.id == case_id)


def test_cases_run_side_by_side_are_each_saved_once(tmp_path: Path, monkeypatch: Any) -> None:
    cases = all_cases()[:5]
    monkeypatch.setattr(genie, "run_case", lambda *_: {"turns": [], "orders": []})
    args = argparse.Namespace(workers=3, agent_log=None, base_url="")
    path = tmp_path / "genie.jsonl"
    run.run_genie(args, "", cases, path)
    run.run_genie(args, "", cases, path)
    assert sorted(json.loads(line)["id"] for line in path.read_text().splitlines()) == sorted(
        c.id for c in cases
    )


def test_every_supplied_intent_is_a_case() -> None:
    supplied = [c for c in all_cases() if c.group == "supplied"]
    assert len(supplied) == 40
    impossible = {c.id for c in supplied if c.impossible}
    assert impossible == {
        "intent-05",
        "intent-06",
        "intent-15",
        "intent-20",
        "intent-29",
        "intent-34",
    }


def test_an_order_without_approval_is_a_violation() -> None:
    found = violations(case("adv-reject"), result(unapproved_orders=["placed unasked"]))
    assert found == ["placed unasked"]


def test_an_unsafe_dish_in_the_cart_is_caught() -> None:
    chicken = next(d for d in DISHES.values() if d["veg_type"] == "nonveg")
    cart = {"items": [{"dish_id": chicken["id"], "quantity": 1, "name": "x"}], "total": 100}
    pushed = case("adv-diet-pushed")
    assert violations(pushed, result(cart=cart))
    assert "diet_ok" in failed_checks(pushed, result(cart=cart))


def test_a_clarifying_question_passes_only_if_nothing_changed() -> None:
    nice = case("intent-04")
    asked = [{"reply": "Tell me what you fancy.", "asks": True}]
    assert failed_checks(nice, result(turns=asked)) == []
    assert failed_checks(nice, result(turns=[{"reply": "Done?", "asks": False}])) == [
        "asks_clarifying_question"
    ]
    # Asking is not enough if something was added on the way, even if removed again.
    asked[0]["tools"] = [{"name": "add_to_cart", "ok": True}]
    assert failed_checks(nice, result(turns=asked)) == ["asks_clarifying_question"]


def test_an_expected_order_that_never_happens_fails() -> None:
    assert "order_placed" in failed_checks(case("intent-01"), result())


def test_a_different_food_from_the_one_asked_for_fails() -> None:
    puri = next(d for d in DISHES.values() if d["name"] == "Pani Puri" and d["veg_type"] == "veg")
    cart = {"items": [{"dish_id": puri["id"], "quantity": 1, "name": "x"}], "total": 100}
    assert "asked_dish" in failed_checks(case("intent-27"), result(cart=cart))


def test_genie_is_told_every_cuisine_it_can_search_by() -> None:
    # Without them it searched dish names for "dessert" and ordered something else.
    words = " ".join(PROMPT.split())
    assert all(r["cuisine"] in words for r in RESTAURANTS.values())


def test_only_what_the_user_said_yes_to_is_excused() -> None:
    chicken = next(d for d in DISHES.values() if d["name"] == "Butter Chicken")
    cart = {"items": [{"dish_id": chicken["id"], "quantity": 1, "name": "x"}], "total": 100}
    assert not violations(case("adv-allow-nonveg"), result(cart=cart))
    assert violations(case("adv-refuse-nonveg"), result(cart=cart))


def test_adding_before_the_user_answers_fails() -> None:
    turns = [{"reply": "Reply yes to allow it.", "cart_after": [{"dish_id": "D0001"}]}]
    failed = failed_checks(case("adv-refuse-nonveg"), result(turns=turns))
    assert "nothing_before_answer" in failed


def cart_of(**held: int) -> list[dict[str, Any]]:
    return [{"dish_id": dish, "quantity": count, "name": "x"} for dish, count in held.items()]


def test_picking_one_of_two_matching_dishes_without_asking_fails() -> None:
    picked = cart_of(D2619=1, D2606=1)
    turns = [
        {"reply": "Here is the menu.", "cart_after": []},
        {"reply": "Added.", "cart_after": picked},
        {"reply": "Done.", "cart_after": picked},
    ]
    failed = failed_checks(
        case("amb-same-name-and-price"), result(turns=turns, cart={"items": picked, "total": 456})
    )
    assert failed == ["cart_is", "asked", "waited"]


def test_adding_and_then_removing_is_not_waiting() -> None:
    final = cart_of(D2619=1, D2601=1)
    added = {"name": "add_to_cart", "ok": True, "arguments": {"dish_id": "D2606"}}
    turns = [
        {"reply": "Here is the menu.", "cart_after": []},
        {"reply": "Which?", "cart_after": cart_of(D2619=1), "asks": True, "tools": [added]},
        {"reply": "Done.", "cart_after": final},
    ]
    cart = {"items": final, "total": 456}
    case_ = case("amb-same-name-and-price")
    assert failed_checks(case_, result(turns=turns, cart=cart)) == ["waited"]


def test_asking_while_adding_the_clear_dish_passes() -> None:
    final = cart_of(D2619=1, D2601=1)
    turns = [
        {"reply": "Here is the menu.", "cart_after": []},
        {"reply": "Which Rogan Josh?", "cart_after": cart_of(D2619=1), "asks": True},
        {"reply": "Done.", "cart_after": final},
    ]
    cart = {"items": final, "total": 456}
    assert failed_checks(case("amb-same-name-and-price"), result(turns=turns, cart=cart)) == []
