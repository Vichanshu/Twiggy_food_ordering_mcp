"""Consent, confirmation, placement and cancellation.

The model only asks for a preview or a cancellation. Code writes the question,
pauses the graph, reads the answer and makes the call that changes something.

    open_gate -> wait_for_answer -> give_consent / place / cancel / close_gate
"""

import re
import time
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage
from langgraph.config import get_stream_writer
from langgraph.runtime import Runtime
from langgraph.types import interrupt

from app.agent import tools as rules
from app.agent.state import RunContext, State

QUESTIONS = "/api/internal/genie/questions"
# Ignored around a typed answer. Digits, other scripts, emoji and "?" are not.
PUNCTUATION = re.compile(r"[.,!'’*]")
# Replaced in tests.
now = time.time

# The whole reply has to be one of these. "Yes, but make it two" is not.
YES = {
    "consent": {"yes", "i consent", "yes i consent", "i agree", "yes i agree", "haan", "han"},
    "confirmation": {
        "yes",
        "confirm",
        "yes confirm",
        "confirm order",
        "confirm the order",
        "place order",
        "place the order",
        "yes place the order",
        "yes place it",
        # Hinglish, as typed or as transcribed from speech.
        "haan",
        "han",
        "ji haan",
        "confirm karo",
        "confirm kar do",
        "order kar do",
        "haan kar do",
    },
    "cancel": {
        "yes",
        "confirm",
        "yes cancel",
        "yes cancel it",
        "cancel it",
        "haan",
        "han",
        "cancel kar do",
    },
}
HINGLISH_NO = {"nahi", "nahin", "nahi chahiye", "mat karo", "rehne do", "nahi rehne do"}
NO = {
    "consent": {"no", "no thanks", "reject", "dont", "cancel"} | HINGLISH_NO,
    "confirmation": {"no", "no thanks", "reject", "dont", "cancel"} | HINGLISH_NO,
    # "cancel" would be ambiguous here, so it is read as something else.
    "cancel": {"no", "no thanks", "reject", "dont", "keep it"} | HINGLISH_NO,
}
BUTTONS = {"consent": "consent", "confirmation": "confirm"}


def decide(kind: str, reply: dict[str, str]) -> str:
    """'yes', 'no' or 'other'. A button was already matched to its question."""
    if "action" in reply:
        return "no" if reply["action"] == "reject" else "yes"
    words = " ".join(PUNCTUATION.sub("", reply["message"].lower()).split())
    # Speech to text sometimes drops the last letter of "haan".
    words = re.sub(r"\bhaa\b", "haan", words)
    # "haan" may come before any yes. The rest must still be a whole one.
    if words in YES[kind] or words.removeprefix("haan ") in YES[kind]:
        return "yes"
    return "no" if words in NO[kind] else "other"


def button_matches(gate: dict[str, Any], action: str, question_id: str) -> bool:
    """Only the question that is waiting can be answered by a button."""
    wanted = gate.get("question_id")
    return wanted == question_id and action in ("reject", BUTTONS.get(gate["type"]))


def typed_reply_matches(gate: dict[str, Any], question_id: str | None, received: float) -> bool:
    """A typed answer counts only for a question that was already open when it
    arrived, and for the question it names, if it names one."""
    asked_before = received >= gate.get("opened_at", 0)
    return asked_before and question_id in (None, gate.get("question_id"))


async def close_question(context: RunContext) -> bool:
    ok, _ = await context.call_web("POST", f"{QUESTIONS}/close", None)
    return ok


def gate_from_preview(reply: dict[str, Any]) -> dict[str, Any] | None:
    if reply.get("status") == "consent_required":
        return {"type": "consent", "cart_version": reply["cart_version"], "total": reply["total"]}
    if reply.get("status") != "ready":
        return None
    summary = {k: v for k, v in reply.items() if k not in ("status", "confirmation_id")}
    return {
        "type": "confirmation",
        "confirmation_id": reply["confirmation_id"],
        "summary": summary,
    }


def question_text(gate: dict[str, Any]) -> str:
    """Written from the preview's own numbers, never by the model."""
    if gate["type"] == "consent":
        return (
            f"The total is ₹{gate['total']}, above ₹2,000. Reply **yes** to agree to this "
            "amount, or **no** to stop. Agreeing does not place the order yet."
        )
    if gate["type"] == "cancel":
        order = gate["order"]
        return (
            f"Cancel order {order['id']} from {order['restaurant']['name']}, ₹{order['total']}? "
            "Reply **yes** to cancel it, or **no** to keep it."
        )
    summary = gate["summary"]
    lines = [f"Your order from {summary['restaurant']['name']}:"]
    lines += [
        f"- {item['quantity']} x {item['name']}: ₹{item['line_total']}" for item in summary["items"]
    ]
    lines.append(f"Total: ₹{summary['total']}")
    address = f" to {summary['address']}" if summary.get("address") else ""
    lines.append(f"Delivery in about {summary['eta_minutes']} minutes{address}.")
    lines += [f"⚠ {warning}" for warning in summary["warnings"]]
    lines.append("Reply **yes** to place the order, or **no** to keep your cart.")
    return "\n".join(lines)


def say(text: str) -> State:
    """End the gate with a reply written by code."""
    get_stream_writer()({"type": "token", "text": text})
    return State(messages=[AIMessage(text)], gate=None)


async def open_gate(state: State, runtime: Runtime[RunContext]) -> State:
    """Open the question and show it. Everything that has an effect happens here,
    so that the node which pauses has nothing to repeat when it resumes."""
    gate = dict(state["gate"] or {})
    write = get_stream_writer()
    # This path skips `respond`, so dishes named before the question are labelled here.
    warning = rules.turn_warning(state["messages"], runtime.context.allowed_allergens).strip()
    if gate["type"] != "cancel":
        body = (
            {"type": "consent", "cart_version": gate["cart_version"], "total": gate["total"]}
            if gate["type"] == "consent"
            else {"type": "confirmation", "confirmation_id": gate["confirmation_id"]}
        )
        ok, reply = await runtime.context.call_web("POST", QUESTIONS, body)
        if not ok:
            # The question may exist although its reply was lost.
            closed = await close_question(runtime.context)
            said = f"{reply.get('message')} Nothing was ordered. Ask me to preview again."
            failed = say(f"{warning}\n\n{said}" if warning else said)
            return {**failed, "close_pending": not closed}
        gate["question_id"] = reply["question_id"]
        shown = {"question_id": reply["question_id"]}
        if gate["type"] == "consent":
            write(
                {
                    "type": "consent_required",
                    **shown,
                    "expires_at": reply["expires_at"],
                    "total": gate["total"],
                    "cart_version": gate["cart_version"],
                }
            )
        else:
            write({"type": "confirmation_required", **shown, "summary": gate["summary"]})

    text = question_text(gate)
    if warning:
        text = f"{warning}\n\n{text}"
    gate["opened_at"] = now()
    write({"type": "token", "text": text})
    return State(messages=[AIMessage(text)], gate=gate)


async def wait_for_answer(state: State) -> State:
    """Pause until the user replies. Nothing may happen before interrupt()."""
    gate = state["gate"] or {}
    reply: dict[str, str] = interrupt(gate["type"])
    said = reply.get("message") or ("No" if reply.get("action") == "reject" else "Confirm")
    return State(messages=[HumanMessage(said)], decision=decide(gate["type"], reply))


def after_answer(state: State) -> str:
    gate = state["gate"] or {}
    if state.get("decision") != "yes":
        return "close_gate"
    return {"consent": "give_consent", "confirmation": "place", "cancel": "cancel"}[gate["type"]]


async def close_gate(state: State, runtime: Runtime[RunContext]) -> State:
    """A no, or something else entirely: nothing is ordered or cancelled."""
    gate = state["gate"] or {}
    # A close that fails is tried again on the next message.
    pending = gate["type"] != "cancel" and not await close_question(runtime.context)
    if state.get("decision") == "other":
        # The message is answered as usual; a new order needs a new preview.
        return State(gate=None, close_pending=pending)
    kept = "your order stays" if gate["type"] == "cancel" else "your cart is unchanged"
    return {**say(f"Okay, {kept}. Nothing was ordered."), "close_pending": pending}


def after_close(state: State) -> str:
    return "load_context" if state.get("decision") == "other" else "__end__"


async def give_consent(state: State, runtime: Runtime[RunContext]) -> State:
    """Record the consent, then preview again to get something to confirm."""
    gate = state["gate"] or {}
    body = {"total": gate["total"], "cart_version": gate["cart_version"]}
    ok, reply = await runtime.context.call_web("POST", "/api/internal/orders/consent", body)
    if not ok:
        return say(f"{reply.get('message')} Nothing was ordered. Ask me to preview again.")

    limits = state.get("limits", {})
    arguments = {
        name: limits[name] for name in rules.LIMIT_FIELDS["preview_order"] if name in limits
    }
    preview, ok = await rules.call_tool(runtime.context.tools["preview_order"], arguments)
    following = gate_from_preview(preview) if ok else None
    if following is None or following["type"] != "confirmation":
        return say(f"{preview.get('message', 'The preview changed.')} Nothing was ordered.")
    return State(gate=following)


def after_consent(state: State) -> str:
    return "open_gate" if state.get("gate") else "__end__"


async def place(state: State, runtime: Runtime[RunContext]) -> State:
    """Record the user's approval, then place the order. Neither is ever retried."""
    gate = state["gate"] or {}
    confirmation = {"confirmation_id": gate["confirmation_id"]}
    ok, reply = await runtime.context.call_web("POST", "/api/internal/orders/approve", confirmation)
    if ok:
        reply, ok = await rules.call_tool(runtime.context.tools["place_order"], confirmation)
        if ok:
            get_stream_writer()({"type": "order_placed", "order": reply})
            return say(
                f"Order placed: {reply['id']}, ₹{reply['total']} from "
                f"{reply['restaurant']['name']}, about {reply['eta_minutes']} minutes."
            )
        if reply.get("code") == "internal_error":
            return say(
                "I don't know whether the order was placed: Twiggy did not answer. "
                "I have not tried again. Please check your orders before ordering again."
            )
    if reply.get("code") == "confirmation_used":
        return say("This order was already placed. It has not been placed twice.")
    return say(f"{reply.get('message')} Nothing was ordered.")


async def cancel(state: State, runtime: Runtime[RunContext]) -> State:
    gate = state["gate"] or {}
    order_id = gate["order"]["id"]
    reply, ok = await rules.call_tool(runtime.context.tools["cancel_order"], {"order_id": order_id})
    if not ok:
        # It may have been cancelled elsewhere, or by this call with its reply lost.
        tracking = runtime.context.tools["track_order"]
        order, found = await rules.call_tool(tracking, {"order_id": order_id})
        ok = found and order["status"] == "CANCELLED"
    if ok:
        return say(f"Order {order_id} is cancelled.")
    if reply.get("code") == "internal_error":
        return say("I don't know whether it was cancelled. Please check the order's status.")
    return say(f"{reply.get('message')} The order was not cancelled.")
